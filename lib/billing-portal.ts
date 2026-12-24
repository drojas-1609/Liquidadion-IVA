import "server-only";
import prisma from "./prisma";
import { recordAudit } from "./auth/audit";
import { getAuthClaims } from "./auth/claims";
import { ConflictError, ForbiddenError, UnauthenticatedError, ValidationError } from "./auth/errors";
import { normalizeEmail } from "./users/input";
import { sendInvitationEmail, type DeliveryStatus } from "./users/invitation-mailer";
import type { AcceptIdentity } from "./users/service";

/**
 * Acceso del cliente a /facturacion. No es usuario del estudio: sin Membership, ninguna ruta del estudio le responde.
 * Se relee en cada pedido: al quitarlo, la sesión abierta deja de servir.
 */
const INVITE_MS = 7 * 86_400_000, COOLDOWN_MS = 60_000;
type Scope = { organizationId: string; clientId: string };

export async function requirePortal() {
    const claims = await getAuthClaims();
    if (!claims) throw new UnauthenticatedError();
    const access = await prisma.billingAccess.findFirst({ where: { userId: claims.sub, active: true }, select: { clientId: true, organizationId: true, client: { select: { name: true, cuit: true } } } });
    if (!access || await prisma.membership.findFirst({ where: { profileId: claims.sub }, select: { id: true } })) throw new ForbiddenError("Esta cuenta no tiene acceso para emitir comprobantes. Consultá al estudio.");
    const { client, ...scope } = access;
    return { profileId: claims.sub, scope, client };
}

export interface PortalView { email: string | null; state: "NONE" | "INVITED" | "EXPIRED" | "ACTIVE"; sent: boolean; expiresAt: string | null }
export async function portalView(scope: Scope): Promise<PortalView> {
    const [access, invitation] = await Promise.all([prisma.billingAccess.findFirst({ where: { ...scope, active: true }, select: { email: true } }), prisma.billingInvitation.findFirst({ where: scope })]);
    if (access) return { email: access.email, state: "ACTIVE", sent: true, expiresAt: null };
    if (!invitation) return { email: null, state: "NONE", sent: false, expiresAt: null };
    return { email: invitation.email, state: invitation.expiresAt > new Date() ? "INVITED" : "EXPIRED", sent: invitation.sentAt !== null, expiresAt: invitation.expiresAt.toISOString() };
}

const audit = (scope: Scope, actorProfileId: string, change: string) => ({ organizationId: scope.organizationId, actorProfileId, action: "client.portal" as const, targetType: "Client" as const, targetId: scope.clientId, metadata: { change } });

/** Invita, o vuelve a enviar la invitación. Con otro correo, la anterior deja de valer. */
export async function invitePortal(scope: Scope, profileId: string, rawEmail: unknown, redirectTo: string): Promise<DeliveryStatus> {
    const email = normalizeEmail(rawEmail), now = Date.now();
    if (!email) throw new ValidationError("Ingresá un correo electrónico válido.", "email");
    await prisma.$transaction(async (tx) => {
        const sameEmail = { equals: email, mode: "insensitive" as const };
        if (await tx.billingAccess.findFirst({ where: { ...scope, active: true }, select: { userId: true } })) throw new ConflictError("El cliente ya tiene un acceso. Quitalo antes de invitar a otra persona.");
        if (await tx.billingAccess.findFirst({ where: { email: sameEmail, active: true }, select: { userId: true } })) throw new ConflictError("Ese correo ya tiene acceso para otro cliente.");
        if (await tx.membership.findFirst({ where: { profile: { email: sameEmail } }, select: { id: true } }) || await tx.organizationInvitation.findFirst({ where: { email, status: "PENDING" }, select: { id: true } }))
            throw new ConflictError("Ese correo es de una persona del estudio. Usá el del cliente.");
        const other = await tx.billingInvitation.findUnique({ where: { email } });
        if (other && other.clientId !== scope.clientId) throw new ConflictError("Ese correo ya tiene una invitación para otro cliente.");
        if (other?.sentAt && now - other.sentAt.getTime() < COOLDOWN_MS) throw new ConflictError("La invitación se acaba de enviar. Esperá un minuto antes de reenviarla.");
        const data = { email, expiresAt: new Date(now + INVITE_MS), createdById: profileId, ...(other ? {} : { sentAt: null, authUserId: null }) };
        await tx.billingInvitation.upsert({ where: { clientId: scope.clientId }, create: { ...scope, ...data }, update: data });
        await recordAudit(tx, audit(scope, profileId, "invite"));
    });
    const delivery = await sendInvitationEmail(email, redirectTo);
    if (delivery.status === "SENT") await prisma.billingInvitation.updateMany({ where: { ...scope, email }, data: { sentAt: new Date(), ...(delivery.authUserId ? { authUserId: delivery.authUserId } : {}) } });
    return delivery.status;
}

/** Quita el acceso y anula la invitación. Lo emitido queda. */
export async function revokePortal(scope: Scope, profileId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const access = await tx.billingAccess.updateMany({ where: { ...scope, active: true }, data: { active: false } });
        const invitation = await tx.billingInvitation.deleteMany({ where: scope });
        if (access.count + invitation.count) await recordAudit(tx, audit(scope, profileId, "revoke"));
    });
}

const validFor = (identity: AcceptIdentity) => ({ email: normalizeEmail(identity.email) ?? "", expiresAt: { gt: new Date() }, OR: [{ authUserId: null }, { authUserId: identity.sub }] });
export async function hasPortalInvitation(identity: AcceptIdentity): Promise<boolean> {
    return (await prisma.billingInvitation.count({ where: validFor(identity) })) > 0;
}
export async function acceptPortalInvitation(identity: AcceptIdentity): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const invitation = await tx.billingInvitation.findFirst({ where: validFor(identity) });
        // El borrado decide: si se anuló en el medio, no hay acceso.
        if (!invitation || !(await tx.billingInvitation.deleteMany({ where: { clientId: invitation.clientId, email: invitation.email } })).count) throw new ConflictError("No encontramos una invitación vigente para tu correo. Pedile al estudio que te la reenvíe.");
        if (await tx.membership.findFirst({ where: { profileId: identity.sub }, select: { id: true } })) throw new ConflictError("Esta cuenta es de una persona del estudio. Pedile al estudio que te invite con otro correo.");
        const { clientId, organizationId, email } = invitation, scope = { clientId, organizationId };
        if (await tx.billingAccess.findFirst({ where: { userId: identity.sub, active: true }, select: { userId: true } })) throw new ConflictError("Tu cuenta ya tiene acceso para otra empresa.");
        // La auditoría y las ventas guardan quién emitió.
        await tx.profile.upsert({ where: { id: identity.sub }, create: { id: identity.sub, email }, update: { email } });
        await tx.billingAccess.upsert({ where: { userId: identity.sub }, create: { userId: identity.sub, ...scope, email, active: true }, update: { ...scope, email, active: true } });
        await recordAudit(tx, audit(scope, identity.sub, "accept"));
    });
}

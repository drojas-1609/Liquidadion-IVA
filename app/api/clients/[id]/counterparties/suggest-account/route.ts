import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { VAT_CONDITIONS } from "@/lib/arca/catalogs";
import { MAX_ACCOUNTS, MAX_ACTIVITIES, MAX_HISTORY, type SuggestionActivity } from "@/lib/account-suggestion";
import { suggestAccounts, suggestionConfig } from "@/lib/account-suggestion-claude";

type Ctx = { params: Promise<{ id: string }> };
const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

const ERRORS = {
    TIMEOUT: { status: 504, message: "El servicio de IA no respondió a tiempo. Probá de nuevo o elegí la cuenta a mano." },
    UNAVAILABLE: { status: 502, message: "El servicio de IA no está disponible. Probá de nuevo o elegí la cuenta a mano." },
    AUTH: { status: 502, message: "La clave del servicio de IA no es válida. Revisá ANTHROPIC_API_KEY en la configuración del sitio." },
    RATE_LIMIT: { status: 429, message: "El servicio de IA alcanzó su límite de uso. Probá en unos minutos." },
    INVALID_RESPONSE: { status: 502, message: "El servicio de IA devolvió una respuesta que no se pudo interpretar." },
} as const;

function parseBody(body: unknown) {
    const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    const category: "SALES" | "PURCHASES" | null = b.category === "SALES" || b.category === "PURCHASES" ? b.category : null;
    if (!category) throw new ValidationError("categoría inválida", "category");
    const name = typeof b.name === "string" ? b.name.slice(0, 200) : "";
    const code = b.vatConditionCode === null || b.vatConditionCode === undefined || b.vatConditionCode === "" ? null : Number(b.vatConditionCode);
    if (code !== null && !VAT_CONDITIONS.some((v) => v.code === code)) throw new ValidationError("condición frente al IVA inválida", "vatConditionCode");
    const raw = Array.isArray(b.activities) ? b.activities : [];
    if (raw.length > 50) throw new ValidationError("demasiadas actividades", "activities");
    const activities: SuggestionActivity[] = [];
    for (const a of raw) {
        const r = (typeof a === "object" && a !== null ? a : {}) as Record<string, unknown>;
        if (typeof r.code !== "string" || typeof r.description !== "string" || !/^\d{1,12}$/.test(r.code.trim())) throw new ValidationError("actividad inválida", "activities");
        activities.push({ code: r.code.trim(), description: r.description.slice(0, 200) });
    }
    return { category, name, vatCondition: code === null ? null : VAT_CONDITIONS.find((v) => v.code === code)?.label ?? null, activities: activities.slice(0, MAX_ACTIVITIES) };
}

// POST /api/clients/[id]/counterparties/suggest-account — sugiere cuentas del
// plan del cliente para la ficha de un proveedor o cliente, según sus
// actividades de ARCA (consultadas antes en la misma ficha). NO guarda nada:
// el usuario aplica la sugerencia al formulario y guarda la ficha como siempre.
// Orden: auth -> acceso al cliente con rol de edición -> cuerpo (422) -> plan de
// cuentas (sin cuentas imputables: 422) -> IA (sin clave: 200 NOT_CONFIGURED)
// -> AuditLog counterparty.suggest_account sin nombre, documento ni actividades.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id: clientId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, clientId, ROLES_UPDATE, { module: "IVA" });
    const input = parseBody(await parseJsonBody(request));

    const accounts = await prisma.chartAccount.findMany({
        where: { organizationId, clientId, imputable: true, active: true },
        select: { code: true, name: true },
        orderBy: { code: "asc" },
        take: MAX_ACCOUNTS,
    });
    if (accounts.length === 0) throw new ValidationError("el cliente no tiene cuentas imputables en el plan de cuentas", "contraAccountCode");

    // Asignaciones previas de cuenta de compras (con el nombre de la ficha, si la hay).
    const previous = input.category === "PURCHASES"
        ? await prisma.supplierPurchaseAccount.findMany({ where: { organizationId, clientId }, select: { supplierCuit: true, account: true }, orderBy: { updatedAt: "desc" }, take: MAX_HISTORY })
        : [];
    const names = previous.length > 0
        ? await prisma.clientCounterparty.findMany({ where: { organizationId, clientId, docType: 80, docNumber: { in: previous.map((p) => p.supplierCuit) } }, select: { docNumber: true, name: true } })
        : [];
    const nameBy = new Map(names.map((n) => [n.docNumber, n.name]));
    const history = previous.filter((p) => nameBy.has(p.supplierCuit)).map((p) => ({ supplier: nameBy.get(p.supplierCuit) as string, account: p.account }));

    const config = suggestionConfig();
    const outcome = await suggestAccounts({ ...input, accounts, history }, { config });

    if (outcome.status !== "NOT_CONFIGURED") {
        await recordAudit(prisma, {
            organizationId, actorProfileId: profileId, action: "counterparty.suggest_account", targetType: "Client", targetId: clientId,
            metadata: {
                category: input.category, result: outcome.status === "ERROR" ? `ERROR_${outcome.code}` : outcome.status,
                model: config?.model ?? null, activities: input.activities.length, accounts: accounts.length,
            },
        });
    }

    switch (outcome.status) {
        case "OK":
            return NextResponse.json({ status: "OK", suggestion: outcome.suggestion }, { headers: NO_STORE });
        case "NO_MATCH":
            return NextResponse.json({ status: "NO_MATCH" }, { headers: NO_STORE });
        case "NOT_CONFIGURED":
            return NextResponse.json({ status: "NOT_CONFIGURED", message: "La sugerencia con IA no está configurada: falta ANTHROPIC_API_KEY en la configuración del sitio." }, { headers: NO_STORE });
        case "ERROR": {
            const e = ERRORS[outcome.code];
            return NextResponse.json({ error: { code: `AI_${outcome.code}`, message: e.message } }, { status: e.status, headers: NO_STORE });
        }
    }
});

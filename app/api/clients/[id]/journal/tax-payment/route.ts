import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { buildTaxPaymentEntry, buildTaxPaymentInput } from "@/lib/accounting/journal";
import { obligations, receiptAction } from "@/lib/accounting/receipts";
import { D } from "@/lib/decimal";
import { clientIdcbPercent, JournalAccountError, saveJournalEntry } from "@/lib/accounting/journal-service";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/clients/[id]/journal/tax-payment — asiento del pago de IVA o IIBB
// con VEP. El porcentaje computable del impuesto a los débitos y créditos sale
// del certificado MiPyME del cliente a la fecha del pago.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    const body=await parseJsonBody(request);
    if(body && typeof body==="object" && "operation" in body){
        return NextResponse.json(await receiptAction({organizationId,clientId:id,profileId},body));
    }
    const parsed = buildTaxPaymentInput(body);
    if (!parsed.ok) throw new ValidationError(parsed.error, parsed.field);
    const input = parsed.value;

    const saved = await prisma.$transaction(async (tx) => {
        // Si el importe es el saldo de una deuda con asiento, el pago tiene que descontarla.
        const debts = await obligations(tx, { organizationId, clientId: id }, [input.tax === "VAT" ? "VAT_POSITION" : "IIBB_POSITION"]);
        const debt = debts.find((d) => D(d.pending).gt(0) && D(d.pending).eq(input.capital));
        if (debt) throw new ValidationError(`Ese importe es el saldo del asiento N.º ${debt.number} (${debt.description}). Registralo con el botón «Registrar pago» de esa deuda.`, "capital");
        const idcbPercent = await clientIdcbPercent(tx, { organizationId, clientId: id }, input.date);
        const draft = buildTaxPaymentEntry({ ...input, idcbPercent });
        let r;
        try {
            r = await saveJournalEntry(tx, { organizationId, clientId: id, profileId }, draft, { periodId: null, sourceKey: null });
        } catch (e) {
            if (e instanceof JournalAccountError) throw new ValidationError(e.message, e.field);
            throw e;
        }
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "journal.tax_payment", targetType: "Client", targetId: id, metadata: { tax: input.tax, number: r.number, idcbPercent } });
        return { ...r, idcbPercent };
    });
    return NextResponse.json(saved);
});

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { VAT_CONDITIONS } from "@/lib/arca/catalogs";
import { MAX_ACCOUNTS, MAX_ACTIVITIES, MAX_HISTORY, purchaseAccountText, type SuggestionActivity } from "@/lib/account-suggestion";
import { suggestAccounts, suggestionConfig } from "@/lib/account-suggestion-claude";
import { suggestByRules, type Pick } from "@/lib/account-rules";
import { arcaActivitiesOf } from "@/lib/counterparty-profile";

type Ctx = { params: Promise<{ id: string }> };
const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

function parseBody(body: unknown) {
    const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    const category: "SALES" | "PURCHASES" | null = b.category === "SALES" || b.category === "PURCHASES" ? b.category : null;
    if (!category) throw new ValidationError("categoría inválida", "category");
    const name = typeof b.name === "string" ? b.name.slice(0, 200) : "";
    const docType = typeof b.docType === "number" && Number.isInteger(b.docType) ? b.docType : null;
    const docNumber = typeof b.docNumber === "string" && /^[A-Za-z0-9]{1,20}$/.test(b.docNumber) ? b.docNumber : null;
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
    return { category, provider: b.provider === true, name, docType, docNumber, vatCondition: code === null ? null : VAT_CONDITIONS.find((v) => v.code === code)?.label ?? null, activities: activities.slice(0, MAX_ACTIVITIES) };
}

// POST /api/clients/[id]/counterparties/suggest-account — sugiere cuentas del
// plan del cliente para la ficha de un proveedor o cliente, según sus
// actividades de ARCA (consultadas antes en la misma ficha). NO guarda nada:
// el usuario aplica la sugerencia al formulario y guarda la ficha como siempre.
// Sin IA externa (decisión del estudio 29/11/2026): reglas del cliente,
// historial de sus fichas, tabla predeterminada y palabras (lib/account-rules).
// Sólo si hay ANTHROPIC_API_KEY y las reglas no encontraron cuenta de compras,
// se consulta a Claude (opcional, desactivado sin clave).
// Orden: auth -> acceso al cliente con rol de edición -> cuerpo (422) -> plan de
// cuentas (sin cuentas imputables: 422) -> reglas -> (IA opcional) ->
// AuditLog counterparty.suggest_account sin nombre, documento ni actividades.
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

    const [clientRules, records, purchaseAccounts] = await Promise.all([
        prisma.clientAccountRule.findMany({ where: { organizationId, clientId, category: input.category }, select: { category: true, activityPrefix: true, field: true, accountCode: true } }),
        prisma.clientCounterparty.findMany({ where: { organizationId, clientId, category: input.category }, select: { docType: true, docNumber: true, name: true, contraAccountCode: true, arcaActivities: true } }),
        input.category === "PURCHASES" ? prisma.supplierPurchaseAccount.findMany({ where: { organizationId, clientId }, select: { supplierCuit: true, account: true } }) : Promise.resolve([]),
    ]);
    const accountByCuit = new Map(purchaseAccounts.map((p) => [p.supplierCuit, p.account]));
    const others = records.filter((r) => !(r.docType === input.docType && r.docNumber === input.docNumber));
    const history = others.map((r) => ({
        activities: arcaActivitiesOf(r.arcaActivities).map((a) => a.code),
        contraAccountCode: r.contraAccountCode,
        purchaseAccount: r.docType === 80 ? accountByCuit.get(r.docNumber) ?? null : null,
    }));
    const rules = suggestByRules({ category: input.category, activities: input.activities, accounts, clientRules, history, provider: input.provider });

    // IA opcional: sólo si está configurada y faltó la cuenta de compras.
    let imputation: Pick | null = rules.imputation;
    let aiUsed = false;
    const config = suggestionConfig();
    if (config && input.category === "PURCHASES" && !imputation) {
        const names = new Map(others.map((r) => [r.docNumber, r.name]));
        const aiHistory = purchaseAccounts.filter((p) => names.has(p.supplierCuit)).slice(0, MAX_HISTORY).map((p) => ({ supplier: names.get(p.supplierCuit) as string, account: p.account }));
        const out = await suggestAccounts({ category: input.category, name: input.name, vatCondition: input.vatCondition, activities: input.activities, accounts, history: aiHistory }, { config });
        aiUsed = true;
        if (out.status === "OK" && out.suggestion.imputation) {
            const a = out.suggestion.imputation;
            imputation = { code: a.code, text: purchaseAccountText(a), source: "AI", confidence: out.suggestion.confidence, reason: `Sugerida por IA: ${out.suggestion.reason}` };
        }
    }
    const suggestion = { imputation, counterpart: rules.counterpart };
    const found = suggestion.imputation !== null || suggestion.counterpart !== null;

    await recordAudit(prisma, {
        organizationId, actorProfileId: profileId, action: "counterparty.suggest_account", targetType: "Client", targetId: clientId,
        metadata: {
            category: input.category, result: found ? `OK_${suggestion.imputation?.source ?? "NONE"}_${suggestion.counterpart?.source ?? "NONE"}` : "NO_MATCH",
            model: aiUsed ? config?.model ?? null : null, activities: input.activities.length, accounts: accounts.length,
        },
    });
    return NextResponse.json(found ? { status: "OK", suggestion } : { status: "NO_MATCH" }, { headers: NO_STORE });
});

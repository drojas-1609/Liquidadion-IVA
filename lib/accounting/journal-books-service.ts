import "server-only";
import type { Prisma } from "@prisma/client";
import { D, sum, ZERO } from "../decimal";
import { computeLiquidation } from "../liquidation-calc";
import { loadPeriodLiquidationInput } from "../liquidation-totals";
import { isModeled, voucherSign } from "../invoice-model";
import { ensureRoleAccount } from "../bank-statements/service";
import { counterpartAccount } from "../bank-statements/match";
import { resolveCandidate } from "../account-rules-defaults";
import { ValidationError, NotFoundError } from "../auth/errors";
import { CODES_T } from "../arca/voucher-matrix";
import { resolvePurchaseAccount, type PurchaseAccountSource } from "./book-accounts";
import { buildPurchasesBookEntry, buildSalesBookEntry, bookSourceKey, BookConsistencyError, type PurchaseRow, type SaleRow } from "./journal-books";
import { saveJournalEntry, JournalAccountError } from "./journal-service";
import type { AccountRole } from "./chart-models";

type Tx = Prisma.TransactionClient;
export type BookKind = "PURCHASES_BOOK" | "SALES_BOOK";
export interface BookScope { organizationId: string; clientId: string; profileId: string }

const z = (v: Prisma.Decimal | null | undefined) => (v ? D(v) : ZERO);
const cuitOf = (docType: number | null, docNumber: string | null) => (docType === 80 && docNumber && /^\d{11}$/.test(docNumber) ? docNumber : null);

/**
 * Arma (y con `save`, graba o regenera) el asiento mensual del libro de compras
 * o de ventas del período, por contraparte. Devuelve también los avisos.
 */
export async function buildBookEntry(tx: Tx, scope: BookScope, periodId: string, kind: BookKind, opts: { save: boolean }) {
    const period = await tx.period.findFirst({ where: { id: periodId, organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, month: true, year: true } });
    if (!period) throw new NotFoundError();
    const liqInput = await loadPeriodLiquidationInput(tx, { organizationId: scope.organizationId, periodId });
    if (!liqInput) throw new NotFoundError();
    const liq = computeLiquidation(liqInput);
    const category = kind === "PURCHASES_BOOK" ? "PURCHASES" : "SALES";

    const [invoices, fichas, plan] = await Promise.all([
        tx.invoice.findMany({
            where: { organizationId: scope.organizationId, periodId, category },
            select: {
                category: true, grossIncomeTaxBaseAmount: true, voucherCode: true, netAmount: true, vatAmount: true, totalAmount: true, purchaseAccount: true,
                counterpartyDocType: true, counterpartyDocNumber: true, counterpartyName: true,
                taxedNetAmount: true, totalVatAmount: true, directComputableVatCreditAmount: true, netWithoutVatBreakdownAmount: true,
                nonTaxedAmount: true, exemptAmount: true, vatPerceptionAmount: true, nationalPerceptionAmount: true, iibbPerceptionAmount: true,
                municipalPerceptionAmount: true, internalTaxesAmount: true, otherTaxesAmount: true, voucherTotalAmount: true,
                vatLines: { select: { creditAllocation: true, vatAmount: true } },
            },
        }),
        tx.clientCounterparty.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, docType: true, docNumber: true, name: true, category: true, contraAccountCode: true, arcaActivities: true, arcaStatus: true } }),
        tx.chartAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, imputable: true, active: true }, select: { id: true, code: true, name: true, role: true } }),
    ]);
    const suspenseId = kind==="SALES_BOOK" && !opts.save
        ? plan.find(a=>a.role==="SUSPENSE")?.id ?? "missing-suspense"
        : await ensureRoleAccount(tx, scope, "SUSPENSE");
    const byCode = new Map(plan.map((a) => [a.code, a]));
    const byId = new Map(plan.map((a) => [a.id, a]));
    const roleId = (role: AccountRole) => plan.find((a) => a.role === role)?.id ?? suspenseId;
    const fichaBy = new Map(fichas.map((f) => [`${f.docType}|${f.docNumber}`, f]));
    const planLite = plan.map((a) => ({ code: a.code, name: a.name, role: a.role }));
    const warnings: string[] = [];
    let withoutFicha = 0;

    const counterpartyOf = (docType: number | null, docNumber: string | null, name: string | null) => {
        const f = docType !== null && docNumber ? fichaBy.get(`${docType}|${docNumber}`) : undefined;
        const code = f ? counterpartAccount({ category: f.category === category ? f.category : null, contraAccountCode: f.category === category ? f.contraAccountCode : null }, category === "SALES", planLite) : counterpartAccount({ category, contraAccountCode: null }, category === "SALES", planLite);
        const contraAccountId = (code && byCode.get(code)?.id) || suspenseId;
        if (!f) withoutFicha++;
        return { id: f?.id ?? null, label: f?.name ?? (docType === 99 || !docNumber ? "Consumidor final / sin documento" : `Sin ficha${name ? ` (${name.slice(0, 40)})` : ""}`), contraAccountId };
    };

    if (kind === "PURCHASES_BOOK") {
        const [supplierAccounts, clientRules, providers] = await Promise.all([
            tx.supplierPurchaseAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { supplierCuit: true, account: true } }),
            tx.clientAccountRule.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { category: true, activityPrefix: true, field: true, accountCode: true } }),
            tx.clientIibbProvider.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { cuit: true } }),
        ]);
        const providerCuits = new Set(providers.map((p) => p.cuit));
        const supplierBy = new Map(supplierAccounts.map((s) => [s.supplierCuit, s.account]));
        const sources: Record<PurchaseAccountSource, number> = { INVOICE: 0, SUPPLIER: 0, PROVIDER: 0, ACTIVITY_RULE: 0, ROLE: 0, SUSPENSE: 0 };
        const rows: PurchaseRow[] = invoices.map((inv) => {
            const ficha = inv.counterpartyDocType !== null && inv.counterpartyDocNumber ? fichaBy.get(`${inv.counterpartyDocType}|${inv.counterpartyDocNumber}`) : undefined;
            const acts = Array.isArray(ficha?.arcaActivities) ? (ficha!.arcaActivities as { code: string; description: string }[]).filter((x) => typeof x?.code === "string") : [];
            const res = resolvePurchaseAccount({ invoiceText: inv.purchaseAccount, supplierText: supplierBy.get(cuitOf(inv.counterpartyDocType, inv.counterpartyDocNumber) ?? "") ?? null, activities: acts.map((x) => ({ code: x.code, description: x.description ?? "" })), clientRules, provider: providerCuits.has(cuitOf(inv.counterpartyDocType, inv.counterpartyDocNumber) ?? ""), accounts: planLite });
            sources[res.source]++;
            const expenseAccountId = (res.code && byCode.get(res.code)?.id) || suspenseId;
            const counterparty = counterpartyOf(inv.counterpartyDocType, inv.counterpartyDocNumber, inv.counterpartyName);
            if (!isModeled(inv) || inv.voucherCode === null) {
                // Comprobante heredado o modelado a medias: neto + IVA + resto, con el mismo criterio que la liquidación (isModeled / normalizeInvoiceRow).
                const net = z(inv.netAmount), vat = z(inv.vatAmount), total = z(inv.totalAmount);
                return { sign: 1, counterparty, expenseAccountId, taxedNet: net, netWithoutVat: ZERO, nonTaxed: ZERO, exempt: ZERO, totalVat: vat, directComputable: vat, globalVat: ZERO, vatPerception: ZERO, nationalPerception: ZERO, iibbPerception: ZERO, municipalPerception: ZERO, internalTaxes: ZERO, otherTaxes: total.minus(net).minus(vat), total };
            }
            const globalVat = sum(inv.vatLines.filter((l) => l.creditAllocation === "GLOBAL_PRORATION").map((l) => l.vatAmount));
            return {
                sign: voucherSign(inv.voucherCode), counterparty, expenseAccountId,
                taxedNet: z(inv.taxedNetAmount), netWithoutVat: z(inv.netWithoutVatBreakdownAmount), nonTaxed: z(inv.nonTaxedAmount), exempt: z(inv.exemptAmount),
                totalVat: z(inv.totalVatAmount), directComputable: z(inv.directComputableVatCreditAmount), globalVat,
                vatPerception: z(inv.vatPerceptionAmount), nationalPerception: z(inv.nationalPerceptionAmount), iibbPerception: z(inv.iibbPerceptionAmount), municipalPerception: z(inv.municipalPerceptionAmount),
                internalTaxes: z(inv.internalTaxesAmount), otherTaxes: z(inv.otherTaxesAmount), total: z(inv.voucherTotalAmount),
            };
        });
        const pendingArca = new Set(invoices.map((inv) => fichaBy.get(`${inv.counterpartyDocType}|${inv.counterpartyDocNumber}`)).filter((f) => f?.arcaStatus === "PENDING").map((f) => f!.id)).size;
        if (pendingArca > 0) warnings.push(`${pendingArca} proveedores con actividades pendientes de ARCA: completalas en Proveedores y clientes y regenerá el libro para aplicar las reglas de cuentas.`);
        if (sources.ROLE > 0) warnings.push(`${sources.ROLE} compras sin cuenta de compras ni regla por actividad: se imputaron a «Compras / mercaderías».`);
        if (sources.SUSPENSE > 0) warnings.push(`${sources.SUSPENSE} compras sin cuenta: quedaron en «Partidas pendientes de imputación».`);
        const draft = (() => {
            try {
                return buildPurchasesBookEntry({
                    year: period.year, month: period.month, rows,
                    accounts: { vatCredit: roleId("VAT_CREDIT"), vatDebit: roleId("VAT_DEBIT"), vatPerceptions: roleId("VAT_PERCEPTIONS"), iibbPerceptions: roleId("IIBB_PERCEPTIONS"), nationalPerceptions: roleId("NATIONAL_PERCEPTIONS"), internalTaxes: roleId("INTERNAL_TAXES_COST"), salesTaxed: roleId("SALES_TAXED"), salesExempt: roleId("SALES_EXEMPT"), suspense: suspenseId },
                    // Sólo el crédito por compras: el TurIVA sale de las ventas T y va en el libro de ventas.
                    targetVatCredit: D(liq.iva.creditPurchases),
                    describe: (id) => byId.get(id)?.name ?? "",
                });
            } catch (e) {
                if (e instanceof BookConsistencyError) throw new ValidationError(e.message, "period");
                throw e;
            }
        })();
        return finish(draft, { sources, withoutFicha, invoices: rows.length });
    }

    const turivaIncluded = liqInput.vatSettings?.turivaIncluded === true;
    const rows: SaleRow[] = invoices.map((inv) => {
        const counterparty = counterpartyOf(inv.counterpartyDocType, inv.counterpartyDocNumber, inv.counterpartyName);
        if (!isModeled(inv) || inv.voucherCode === null) {
            const net = z(inv.netAmount), vat = z(inv.vatAmount), total = z(inv.totalAmount);
            return { sign: 1, counterparty, taxedNet: net, netWithoutVat: ZERO, nonTaxed: ZERO, exempt: ZERO, totalVat: vat, collectedTaxes: total.minus(net).minus(vat), turivaCredit: ZERO, total };
        }
        return {
            sign: voucherSign(inv.voucherCode), counterparty,
            taxedNet: z(inv.taxedNetAmount), netWithoutVat: z(inv.netWithoutVatBreakdownAmount), nonTaxed: z(inv.nonTaxedAmount), exempt: z(inv.exemptAmount), totalVat: z(inv.totalVatAmount),
            collectedTaxes: sum([inv.vatPerceptionAmount, inv.nationalPerceptionAmount, inv.iibbPerceptionAmount, inv.municipalPerceptionAmount, inv.internalTaxesAmount, inv.otherTaxesAmount].map(z)),
            turivaCredit: turivaIncluded && (CODES_T as readonly number[]).includes(inv.voucherCode) ? z(inv.totalVatAmount) : ZERO,
            total: z(inv.voucherTotalAmount),
        };
    });
    // Percepciones e impuestos cobrados en ventas → «Retenciones y percepciones a depositar» (decisión del estudio, 29/11/2026).
    const collected = resolveCandidate(["Retenciones y percepciones a depositar"], plan);
    if (!collected && rows.some((r) => !r.collectedTaxes.isZero())) warnings.push("Hay percepciones o impuestos cobrados en ventas y el plan no tiene «Retenciones y percepciones a depositar»: quedaron en «Partidas pendientes de imputación».");
    let draft;
    try {
        draft = buildSalesBookEntry({
            year: period.year, month: period.month, rows,
            accounts: { vatCredit: roleId("VAT_CREDIT"), vatDebit: roleId("VAT_DEBIT"), vatPerceptions: roleId("VAT_PERCEPTIONS"), iibbPerceptions: roleId("IIBB_PERCEPTIONS"), nationalPerceptions: roleId("NATIONAL_PERCEPTIONS"), internalTaxes: roleId("INTERNAL_TAXES_COST"), salesTaxed: roleId("SALES_TAXED"), salesExempt: roleId("SALES_EXEMPT"), suspense: suspenseId, collectedTaxes: collected?.id },
            targetVatDebit: D(liq.iva.debit),
            targetTurivaCredit: D(liq.iva.creditTurIva ?? 0),
        });
    } catch (e) {
        if (e instanceof BookConsistencyError) throw new ValidationError(e.message, "period");
        throw e;
    }
    return finish(draft, { withoutFicha, invoices: rows.length });

    async function finish(entry: ReturnType<typeof buildSalesBookEntry>, stats: Record<string, unknown>) {
        if (withoutFicha > 0) warnings.push(`${withoutFicha} comprobantes sin ficha de la contraparte: van a una línea general (sin saldo por ficha).`);
        if (!entry) return { entry: null, saved: null, warnings, stats };
        if (!opts.save) return { entry, saved: null, warnings, stats };
        try {
            const saved = await saveJournalEntry(tx, scope, entry, { periodId, sourceKey: bookSourceKey(kind, periodId) });
            return { entry, saved, warnings, stats };
        } catch (e) {
            if (e instanceof JournalAccountError) throw new ValidationError(e.message, e.field);
            throw e;
        }
    }
}

import "server-only";
import type { Prisma } from "@prisma/client";
import { ValidationError } from "@/lib/auth/errors";
import { lockClientForUpdate } from "../client-lock";
import { D, sum, ZERO } from "../decimal";
import { isModeled, voucherSign } from "../invoice-model";
import { PURCHASE_SELECT, purchaseRow, VOUCHER, z } from "../income-tax/purchases";
import type { FaInvoiceKind, FaInvoiceLink } from "./fixed-assets";

type Tx = Prisma.TransactionClient;
type Scope = { organizationId: string; clientId: string };
const SELECT = { ...PURCHASE_SELECT, voucherDate: true, pointOfSale: true, number: true, entityName: true } satisfies Prisma.InvoiceSelect;
const CATEGORY = { PURCHASE: "PURCHASES", SALE: "SALES" } as const satisfies Record<FaInvoiceKind, string>;

/** Facturas con lo que vale cada una sin el IVA computable y lo que ya tomó cada bien. Las notas de crédito no se asocian. */
async function loadValues(tx: Tx, s: Scope, where: Prisma.InvoiceWhereInput, take?: number) {
    const rows = await tx.invoice.findMany({ where: { AND: [{ organizationId: s.organizationId, period: { clientId: s.clientId }, voucherDate: { not: null } }, where] }, select: SELECT, orderBy: [{ voucherDate: "desc" }, { number: "desc" }], take });
    const ids = rows.map((r) => r.id);
    const [vat, links] = await Promise.all([
        tx.invoiceVatLine.findMany({ where: { invoiceId: { in: ids }, organizationId: s.organizationId, creditAllocation: "GLOBAL_PRORATION" }, select: { invoiceId: true, vatAmount: true } }),
        tx.fixedAssetInvoice.findMany({ where: { invoiceId: { in: ids }, organizationId: s.organizationId }, select: { invoiceId: true, assetId: true, amount: true } }),
    ]);
    return rows.flatMap((i) => {
        const modeled = isModeled(i) && i.voucherCode !== null;
        if (modeled && voucherSign(i.voucherCode!) !== 1) return [];
        const value = i.category === "SALES"
            ? modeled ? sum([i.taxedNetAmount, i.netWithoutVatBreakdownAmount, i.nonTaxedAmount, i.exemptAmount].map(z)) : i.netAmount
            : purchaseRow(i, sum(vat.filter((l) => l.invoiceId === i.id).map((l) => l.vatAmount)), new Map()).amount;
        return [{
            id: i.id, category: i.category, date: i.voucherDate!.toISOString().slice(0, 10), name: (i.counterpartyName ?? i.entityName ?? "").trim(),
            label: `${VOUCHER.get(i.voucherCode ?? -1)?.legacyLabel ?? VOUCHER.get(i.voucherCode ?? -1)?.label ?? "Comprobante"} ${String(i.pointOfSale).padStart(5, "0")}-${String(i.number).padStart(8, "0")}`,
            value, taken: links.filter((l) => l.invoiceId === i.id),
        }];
    });
}
type Loaded = Awaited<ReturnType<typeof loadValues>>[number];
const view = (i: Loaded) => { const free = i.value.minus(sum(i.taken.map((t) => t.amount))); return { id: i.id, date: i.date, name: i.name, label: i.label, value: i.value.toFixed(2), available: (free.isNegative() ? ZERO : free).toFixed(2) }; };
export type AssetInvoice = ReturnType<typeof view>;

/** Facturas para asociar. Sin texto: las marcadas como bienes de uso que todavía no están tomadas del todo. */
export async function findAssetInvoices(tx: Tx, s: Scope, kind: FaInvoiceKind, text = ""): Promise<AssetInvoice[]> {
    const q = text.trim().slice(0, 80), number = Number(/(\d{1,8})$/.exec(q)?.[1] ?? NaN);
    const where: Prisma.InvoiceWhereInput = q
        ? { OR: [{ counterpartyName: { contains: q, mode: "insensitive" } }, { entityName: { contains: q, mode: "insensitive" } }, ...(Number.isNaN(number) ? [] : [{ number }])] }
        : kind === "PURCHASE" ? { purchaseCreditConcept: "CAPITAL_GOODS" } : { saleOperationType: "CAPITAL_GOODS" };
    return (await loadValues(tx, s, { category: CATEGORY[kind], ...where }, q ? 50 : 500)).map(view).filter((i) => Number(i.available) > 0);
}

/** Datos de las facturas ya asociadas, para mostrarlas. */
export async function linkedInvoices(tx: Tx, s: Scope): Promise<AssetInvoice[]> {
    return (await loadValues(tx, s, { fixedAssets: { some: {} } })).map(view);
}

/** Cada factura es del cliente y del libro que corresponde, y entre todos los bienes no se toma más de lo que vale. */
export async function checkLinks(tx: Tx, s: Scope, assetId: string | null, links: readonly FaInvoiceLink[]) {
    if (links.length === 0) return;
    const ids = [...new Set(links.map((l) => l.invoiceId))];
    // Dos altas simultáneas no pueden tomar el mismo importe.
    await lockClientForUpdate(tx, s.clientId, s.organizationId);
    const byId = new Map((await loadValues(tx, s, { id: { in: ids } })).map((i) => [i.id, i]));
    for (const l of links) {
        const i = byId.get(l.invoiceId);
        if (!i || i.category !== CATEGORY[l.kind]) throw new ValidationError("Una de las facturas asociadas no está entre las del cliente.", "invoices");
        const free = i.value.minus(sum(i.taken.filter((t) => t.assetId !== assetId).map((t) => t.amount)));
        if (D(l.amount).greaterThan(free)) throw new ValidationError(`${i.label}: quedan $ ${free.isNegative() ? "0.00" : free.toFixed(2)} para asociar a este bien.`, "invoices");
    }
}

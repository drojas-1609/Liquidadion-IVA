import "server-only";
import type { PrismaClient } from "@prisma/client";
import { pageWindow } from "./pagination";
import { supplierAccountCuit } from "./supplier-purchase-account";
import { purchaseText } from "./account-rules";
import { resolvePurchaseAccount, type PurchaseAccountSource } from "./accounting/book-accounts";
import { counterpartAccount } from "./bank-statements/match";
import { arcaActivitiesOf, inferredVatCondition } from "./counterparty-profile";

/**
 * Proveedores y clientes del cliente (módulo Comprobantes): una fila por
 * documento de contraparte, armada con sus comprobantes de TODOS los períodos y
 * con la ficha guardada (ClientCounterparty) cuando existe. Lectura pura.
 */
export interface CounterpartyRow {
    docType: number;
    docNumber: string;
    /** Nombre de la ficha, o el del comprobante más reciente. */
    name: string;
    vatConditionCode: number | null;
    hasRecord: boolean;
    recordUpdatedAt: string | null;
    invoices: number;
    lastDate: string | null;
    /** Nombres distintos con que figura en los comprobantes (para detectar diferencias). */
    namesInInvoices: number;
    /** Cuenta de compras guardada en la ficha (texto). */
    purchaseAccount: string | null;
}

/** Cuenta que usa el libro para esta contraparte: la de compras (proveedores) o la deudora (clientes). */
export interface BookAccountView { text: string | null; source: PurchaseAccountSource | "RECORD" }

/** Filtros de la lista: texto (nombre, documento) u opción ("none" = vacío), y orden por columna. */
export interface CounterpartyFilters {
    name?: string;
    doc?: string;
    /** Código de condición IVA o "none". */
    condition?: string;
    /** "with" o "none". */
    invoices?: string;
    /** Mes del último comprobante (AAAA-MM) o "none". */
    last?: string;
    /** Texto de la cuenta del libro o "none". */
    account?: string;
    sort?: CounterpartySort;
    desc?: boolean;
}
export const COUNTERPARTY_SORTS = ["name", "doc", "condition", "invoices", "last", "account"] as const;
export type CounterpartySort = (typeof COUNTERPARTY_SORTS)[number];

export async function listCounterparties(
    db: Pick<PrismaClient, "invoice" | "clientCounterparty" | "supplierPurchaseAccount" | "chartAccount" | "clientAccountRule" | "clientIibbProvider">,
    scope: { organizationId: string; clientId: string },
    category: "SALES" | "PURCHASES",
    query: string,
    requestedPage: number,
    onlyReview = false,
    /** Filtros y orden de las columnas (como los de Excel). */
    filters: CounterpartyFilters = {},
) {
    const where = { organizationId: scope.organizationId, clientId: scope.clientId, category, counterpartyDocType: { not: null }, counterpartyDocNumber: { not: null } };
    const groups = await db.invoice.groupBy({
        by: ["counterpartyDocType", "counterpartyDocNumber"],
        where,
        _count: { _all: true },
        _max: { voucherDate: true },
    });
    const names = await db.invoice.groupBy({ by: ["counterpartyDocType", "counterpartyDocNumber", "counterpartyName"], where, _max: { voucherDate: true } });
    const records = await db.clientCounterparty.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId } });
    const accounts = category === "PURCHASES"
        ? await db.supplierPurchaseAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { supplierCuit: true, account: true } })
        : [];
    const key = (t: number, n: string) => `${t}|${n}`;
    const recordBy = new Map(records.map((r) => [key(r.docType, r.docNumber), r]));
    const accountBy = new Map(accounts.map((a) => [a.supplierCuit, a.account]));
    const namesBy = new Map<string, { name: string; at: number }[]>();
    for (const n of names) {
        const k = key(n.counterpartyDocType as number, n.counterpartyDocNumber as string);
        namesBy.set(k, [...(namesBy.get(k) ?? []), { name: (n.counterpartyName ?? "").trim(), at: n._max.voucherDate?.getTime() ?? 0 }]);
    }

    let rows: CounterpartyRow[] = groups.map((g) => {
        const docType = g.counterpartyDocType as number, docNumber = g.counterpartyDocNumber as string;
        const k = key(docType, docNumber);
        const rec = recordBy.get(k);
        const seen = (namesBy.get(k) ?? []).filter((n) => n.name !== "").sort((a, b) => b.at - a.at);
        return {
            docType, docNumber,
            name: rec?.name ?? seen[0]?.name ?? "",
            vatConditionCode: rec?.vatConditionCode ?? inferredVatCondition(category, docType),
            hasRecord: rec !== undefined,
            recordUpdatedAt: rec?.updatedAt.toISOString() ?? null,
            invoices: g._count._all,
            lastDate: g._max.voucherDate ? g._max.voucherDate.toISOString().slice(0, 10) : null,
            namesInInvoices: new Set(seen.map((n) => n.name)).size,
            purchaseAccount: category === "PURCHASES" ? accountBy.get(supplierAccountCuit(docType, docNumber) ?? "") ?? null : null,
        };
    });
    // Fichas dadas de alta en este libro que todavía no tienen comprobantes.
    const listed = new Set(rows.map((r) => key(r.docType, r.docNumber)));
    for (const rec of records) {
        if (rec.category !== category || listed.has(key(rec.docType, rec.docNumber))) continue;
        rows.push({
            docType: rec.docType, docNumber: rec.docNumber, name: rec.name, vatConditionCode: rec.vatConditionCode ?? inferredVatCondition(category, rec.docType), hasRecord: true,
            recordUpdatedAt: rec.updatedAt.toISOString(), invoices: 0, lastDate: null, namesInInvoices: 0,
            purchaseAccount: category === "PURCHASES" ? accountBy.get(supplierAccountCuit(rec.docType, rec.docNumber) ?? "") ?? null : null,
        });
    }
    const q = query.trim().toLocaleLowerCase("es-AR");
    if (q) {
        const digits = q.replace(/\D/g, "");
        rows = rows.filter((r) => r.name.toLocaleLowerCase("es-AR").includes(q) || (digits !== "" && r.docNumber.includes(digits)));
    }
    rows.sort((a, b) => a.name.localeCompare(b.name, "es-AR") || a.docNumber.localeCompare(b.docNumber));
    const scoped = { organizationId: scope.organizationId, clientId: scope.clientId };
    const [plan, clientRules, providers] = await Promise.all([
        db.chartAccount.findMany({ where: { ...scoped, imputable: true, active: true }, select: { code: true, name: true, role: true } }),
        db.clientAccountRule.findMany({ where: scoped, select: { category: true, activityPrefix: true, field: true, accountCode: true } }),
        category === "PURCHASES" ? db.clientIibbProvider.findMany({ where: scoped, select: { cuit: true } }) : [],
    ]);
    const providerCuits = new Set(providers.map((p) => p.cuit));
    const planBy = new Map(plan.map((a) => [a.code, a]));
    // Mismas funciones que el asiento del libro (journal-books-service): la lista muestra lo que se va a imputar.
    const bookAccount = (r: CounterpartyRow): BookAccountView => {
        const rec = recordBy.get(key(r.docType, r.docNumber));
        if (category === "SALES") {
            const own = rec?.category === "SALES" ? rec.contraAccountCode : null;
            const code = counterpartAccount({ category, contraAccountCode: own }, true, plan);
            const acc = code ? planBy.get(code) : undefined;
            return { text: acc ? purchaseText(acc) : null, source: !acc ? "SUSPENSE" : code === own ? "RECORD" : "ROLE" };
        }
        const res = resolvePurchaseAccount({ invoiceText: null, supplierText: r.purchaseAccount, activities: arcaActivitiesOf(rec?.arcaActivities), clientRules, provider: providerCuits.has(supplierAccountCuit(r.docType, r.docNumber) ?? ""), accounts: plan });
        const acc = res.code ? planBy.get(res.code) : undefined;
        return { text: acc ? purchaseText(acc) : null, source: res.source };
    };
    const all = rows.map((r) => ({ ...r, bookAccount: bookAccount(r) }));
    // Para revisar a mano: sin cuenta, en la cuenta general de compras por falta de regla, o con una cuenta en la ficha que no es del plan.
    const review = all.filter((r) => r.bookAccount.source === "SUSPENSE" || (category === "PURCHASES" && (r.bookAccount.source === "ROLE" || (r.purchaseAccount !== null && r.bookAccount.source !== "SUPPLIER"))));
    const conditionKey = (r: CounterpartyRow) => (r.vatConditionCode === null ? "none" : String(r.vatConditionCode));
    const accountKey = (r: (typeof all)[number]) => r.bookAccount.text ?? "none";
    const lastKey = (r: CounterpartyRow) => r.lastDate?.slice(0, 7) ?? "none";
    const cmp = (a: string, b: string) => a.localeCompare(b, "es-AR", { numeric: true });
    const options = (keys: string[], desc = false) => [...new Set(keys)].sort((a, b) => (a === "none" ? 1 : b === "none" ? -1 : desc ? cmp(b, a) : cmp(a, b)));
    const filterOptions = { conditions: options(all.map(conditionKey)), accounts: options(all.map(accountKey)), lasts: options(all.map(lastKey), true) };
    const has = (v: string, part?: string) => !part || v.toLocaleLowerCase("es-AR").includes(part.toLocaleLowerCase("es-AR"));
    const shown = (onlyReview ? review : all).filter((r) => has(r.name, filters.name) && has(r.docNumber, filters.doc?.replace(/\D/g, ""))
        && (!filters.condition || conditionKey(r) === filters.condition) && (!filters.account || accountKey(r) === filters.account)
        && (!filters.last || lastKey(r) === filters.last) && (!filters.invoices || (filters.invoices === "none") === (r.invoices === 0)));
    if (filters.sort) {
        const value: Record<CounterpartySort, (r: (typeof all)[number]) => string | number> = {
            name: (r) => r.name, doc: (r) => r.docNumber, condition: (r) => r.vatConditionCode ?? 999, invoices: (r) => r.invoices,
            last: (r) => r.lastDate ?? "", account: (r) => r.bookAccount.text ?? "",
        };
        const get = value[filters.sort];
        const dir = filters.desc ? -1 : 1;
        shown.sort((a, b) => { const x = get(a), y = get(b); return dir * (typeof x === "number" && typeof y === "number" ? x - y : cmp(String(x), String(y))); });
    }
    const window = pageWindow(requestedPage, shown.length);
    return { rows: shown.slice(window.skip, window.skip + window.pageSize), window, total: shown.length, reviewCount: review.length, filterOptions };
}

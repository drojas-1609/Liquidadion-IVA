import { Prisma } from "@prisma/client";
import { fmtDate, longDate, pdfAmount, type Sheet, type StatementsPdfMeta, type TableRow } from "./statements-pdf";

/**
 * EECC E7b: libro Inventarios y Balances. Inventario detallado al cierre (saldos
 * por cuenta, créditos y deudas por contraparte, bienes de uso, bienes de cambio e
 * inversiones) seguido de la transcripción de los estados contables. Lógica pura:
 * recibe lo ya leído (importes como texto con 2 decimales) y devuelve las hojas
 * que dibuja renderStatementsPdf.
 */

export interface BookAccount { code: string; name: string; amount: string }
export interface BookCounterparty { account: string; counterparty: string; amount: string }
export interface BookFixedAsset { category: string; description: string; acquisitionDate: string; cost: string; usefulLifeYears: number; disposalDate: string | null }
export interface BookInventoryItem { code: string | null; description: string; unit: string | null; quantity: string; unitCost: string; total: string }
export interface BookInvestment { kind: string; description: string; currency: string; quantity: string; unitPrice: string; exchangeRate: string | null; total: string }
export interface InventoryBookInput {
    /** Saldos al cierre del libro ajustado (deudor positivo), sin las cuentas en cero. */
    accounts: BookAccount[];
    counterparties: BookCounterparty[];
    fixedAssets: BookFixedAsset[];
    inventory: BookInventoryItem[];
    investments: BookInvestment[];
}

const neg = (v: string) => v.startsWith("-");
const abs = (v: string) => v.replace(/^-/, "");
/** Suma exacta de importes con 2 decimales. */
export const sumAmounts = (vs: readonly string[]): string => vs.reduce((t, v) => t.add(new Prisma.Decimal(v)), new Prisma.Decimal(0)).toFixed(2);
const none = (what: string): Sheet["blocks"] => [{ kind: "paragraph", text: `No hay ${what} al cierre del ejercicio.` }];

/** statements: las hojas de los estados (buildStatementsSheets); se transcriben sin su carátula ni su índice. */
export function inventoryBookSheets(x: InventoryBookInput, meta: StatementsPdfMeta, statements: readonly Sheet[]): Sheet[] {
    const end = meta.fiscalYear.endDate;
    const base = { indexLabel: null, landscape: false, legend: null, footer: "NONE" as const };
    const debit = x.accounts.filter((a) => !neg(a.amount)).map((a) => a.amount);
    const credit = x.accounts.filter((a) => neg(a.amount)).map((a) => abs(a.amount));
    const accountRows: TableRow[] = [
        ...x.accounts.map((a) => ({ cells: [a.code, a.name, neg(a.amount) ? "" : pdfAmount(a.amount), neg(a.amount) ? pdfAmount(abs(a.amount)) : ""] })),
        { cells: ["", "Totales", pdfAmount(sumAmounts(debit)), pdfAmount(sumAmounts(credit))], bold: true, rule: true },
    ];
    const cpByAccount = new Map<string, BookCounterparty[]>();
    for (const c of x.counterparties) cpByAccount.set(c.account, [...(cpByAccount.get(c.account) ?? []), c]);
    const cpRows: TableRow[] = [...cpByAccount].flatMap(([account, rows]) => [
        { cells: [account, ""], bold: true },
        ...rows.map((r) => ({ cells: [r.counterparty, pdfAmount(r.amount)], indent: 1 })),
        { cells: ["Total de la cuenta", pdfAmount(sumAmounts(rows.map((r) => r.amount)))], bold: true, rule: true },
    ]);
    const statementSheets = statements.filter((s) => s.key !== "cover" && s.key !== "index");
    return [
        {
            ...base, key: "cover", title: "LIBRO INVENTARIOS Y BALANCES",
            subtitle: `${meta.entity.name} · Inventario y balance al ${longDate(end)}`,
            blocks: [
                { kind: "spacer" },
                { kind: "fields", rows: [["Ejercicio", `${meta.fiscalYear.number ? `N° ${meta.fiscalYear.number}, ` : ""}del ${fmtDate(meta.fiscalYear.startDate)} al ${fmtDate(end)}`], ["Contenido", "Inventario detallado al cierre y transcripción de los estados contables"]] },
            ],
        },
        {
            ...base, key: "book-accounts", title: `Inventario al ${fmtDate(end)}: saldos por cuenta`, subtitle: "Saldos del libro ajustado por inflación, en moneda de cierre",
            blocks: x.accounts.length ? [{ kind: "table", columns: [{ header: "Código", width: 0.15 }, { header: "Cuenta", width: 0.49 }, { header: "Saldo deudor", width: 0.18, align: "right" }, { header: "Saldo acreedor", width: 0.18, align: "right" }], rows: accountRows }] : none("saldos"),
        },
        {
            ...base, key: "book-counterparties", title: "Créditos y deudas por contraparte", subtitle: "Saldo de cada cuenta de créditos y deudas abierto por ficha (deudor positivo)",
            blocks: cpRows.length ? [{ kind: "table", columns: [{ header: "Cuenta / contraparte", width: 0.75 }, { header: "Saldo", width: 0.25, align: "right" }], rows: cpRows }] : none("créditos ni deudas con contrapartes"),
        },
        {
            ...base, key: "book-fixed-assets", title: "Bienes de uso e intangibles: detalle", subtitle: "Valores de origen históricos; la valuación al cierre figura en el anexo de bienes de uso",
            blocks: x.fixedAssets.length ? [{ kind: "table", columns: [{ header: "Rubro", width: 0.2 }, { header: "Bien", width: 0.38 }, { header: "Alta", width: 0.12 }, { header: "Vida útil", width: 0.1, align: "right" }, { header: "Costo", width: 0.2, align: "right" }], rows: x.fixedAssets.map((f) => ({ cells: [f.category, f.disposalDate ? `${f.description} (baja ${fmtDate(f.disposalDate)})` : f.description, fmtDate(f.acquisitionDate), `${f.usefulLifeYears} años`, pdfAmount(f.cost)] })) }] : none("bienes de uso ni intangibles"),
        },
        {
            ...base, key: "book-inventory", title: "Bienes de cambio: recuento valuado", subtitle: "Cantidad × costo unitario de la última compra",
            blocks: x.inventory.length ? [{ kind: "table", columns: [{ header: "Artículo", width: 0.4 }, { header: "Cantidad", width: 0.15, align: "right" }, { header: "Unidad", width: 0.1 }, { header: "Costo unitario", width: 0.15, align: "right" }, { header: "Total", width: 0.2, align: "right" }], rows: [
                ...x.inventory.map((i) => ({ cells: [i.code ? `${i.code} – ${i.description}` : i.description, i.quantity, i.unit ?? "", i.unitCost, pdfAmount(i.total)] })),
                { cells: ["Total", "", "", "", pdfAmount(sumAmounts(x.inventory.map((i) => i.total)))], bold: true, rule: true },
            ] }] : none("bienes de cambio inventariados"),
        },
        {
            ...base, key: "book-investments", title: "Inversiones: tenencias al cierre", subtitle: "Cantidad × cotización de cierre (× tipo de cambio para las de moneda extranjera)",
            footer: "ADMIN_END",
            blocks: x.investments.length ? [{ kind: "table", columns: [{ header: "Inversión", width: 0.4 }, { header: "Cantidad", width: 0.15, align: "right" }, { header: "Cotización", width: 0.15, align: "right" }, { header: "Tipo de cambio", width: 0.1, align: "right" }, { header: "Total", width: 0.2, align: "right" }], rows: [
                ...x.investments.map((i) => ({ cells: [`${i.description} (${i.kind}, ${i.currency})`, i.quantity, i.unitPrice, i.exchangeRate ?? "", pdfAmount(i.total)] })),
                { cells: ["Total", "", "", "", pdfAmount(sumAmounts(x.investments.map((i) => i.total)))], bold: true, rule: true },
            ] }] : none("inversiones"),
        },
        ...statementSheets,
    ];
}

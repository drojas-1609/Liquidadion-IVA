import "server-only";
import { Prisma } from "@prisma/client";
import { IVA_SIMPLE_FILE_NAMES } from "../vat-export/iva-simple-csv";
import { LID_FILE_NAMES } from "../vat-export/lid-writer";
import { F2051_FILE_NAMES } from "../vat-export/f2051-csv";
import { determinationRows } from "./determination";
import type { ArcaFilingTask, FilingBook, FilingDeclaration, FilingFile, FilingProration } from "./filing-browser";

/** Renglón del cotejo entre la app y ARCA. */
export interface FilingLine { label: string; app: string; arca: string; ok: boolean; money?: boolean }

export type FilingPlan = Pick<ArcaFilingTask, "sales" | "salesTurIva" | "purchases" | "proration" | "annexI" | "art91" | "opening" | "expected">;

interface PlanInput {
    files: { name: string; data: Uint8Array }[];
    info: { name: string; records: number }[];
    /** Compras por $0,00: no van en el archivo, pero ARCA las cuenta (lib/vat-export/classification.ts). */
    emptyPurchases: number;
    creditProrationMode: string;
    adjustments: { regime: string; contributionsAmount: Prisma.Decimal; computableAmount: Prisma.Decimal }[];
    /** Art. 91: importe aplicado (hasta el débito), que es el que suma ARCA. */
    creditArt91Applied: Prisma.Decimal.Value;
    /** Pestaña «CF Computable Global» (mismas fórmulas que el LEEME); null sin prorrateo global. */
    proration: FilingProration | null;
}

/** Motivo por el que la carga automática todavía no admite el período; null si lo admite. */
export function filingUnsupported(input: { files: { name: string }[]; creditProrationMode: string }): string | null {
    // Relevadas el 21/12/2026: TurIVA de ventas y «CF Computable Global». La pestaña TurIVA de compras no se vio con datos.
    if (input.files.some((f) => f.name.startsWith("LIBRO_IVA_DIGITAL_COMPRAS_TURIVA_")))
        return "El período tiene compras TurIVA y esa pestaña de ARCA todavía no está relevada con datos. Cargá el paquete a mano.";
    return null;
}

/** Lo que el robot carga y los totales que ARCA debe mostrar, sólo a partir de los archivos del paquete. */
export function filingPlan(input: PlanInput): FilingPlan {
    const file = (name: string): FilingFile | null => {
        const found = input.files.find((f) => f.name === name);
        return found ? { name, content: Buffer.from(found.data).toString("base64") } : null;
    };
    const book = (cbteName: string, aliquotsName: string, kept = 0): FilingBook | null => {
        const cbte = file(cbteName);
        return cbte && { cbte, aliquots: file(aliquotsName), records: (input.info.find((f) => f.name === cbteName)?.records ?? 0) + kept };
    };
    // Suma una columna de un CSV de la apertura (encabezado, «;» y coma decimal).
    const sum = (name: string, column: number) => {
        const found = input.files.find((f) => f.name === name);
        const rows = found ? Buffer.from(found.data).toString("latin1").split("\r\n").slice(1) : [];
        return rows.filter(Boolean).reduce((total, row) => total.plus(row.split(";")[column].replace(",", ".") || 0), new Prisma.Decimal(0));
    };
    const adjustment = (regime: string) => {
        const a = input.adjustments.find((x) => x.regime === regime);
        return a ? { contributions: a.contributionsAmount.toFixed(2), computable: a.computableAmount.toFixed(2) } : null;
    };
    const annexI = adjustment("LEY_27541_ANEXO_I");
    // ARCA suma al crédito el IVA de las ventas TurIVA: últimas 15 posiciones (centavos) de cada alícuota.
    const turIvaVat = () => {
        const found = input.files.find((f) => f.name === LID_FILE_NAMES.SALES_TURIVA_ALIQUOTS);
        const rows = found ? Buffer.from(found.data).toString("latin1").split("\r\n").filter(Boolean) : [];
        return rows.reduce((total, row) => total.plus(new Prisma.Decimal(row.slice(-15)).div(100)), new Prisma.Decimal(0));
    };
    const N = IVA_SIMPLE_FILE_NAMES;
    return {
        sales: book(LID_FILE_NAMES.SALES_GENERAL_VOUCHERS, LID_FILE_NAMES.SALES_GENERAL_ALIQUOTS),
        salesTurIva: book(LID_FILE_NAMES.SALES_TURIVA_VOUCHERS, LID_FILE_NAMES.SALES_TURIVA_ALIQUOTS),
        proration: input.proration,
        purchases: book(LID_FILE_NAMES.PURCHASES_GENERAL_VOUCHERS, LID_FILE_NAMES.PURCHASES_GENERAL_ALIQUOTS, input.emptyPurchases),
        annexI, art91: adjustment("LEY_27467_ART_91"),
        opening: { credit: file(N.CREDIT), creditRestitution: file(N.CREDIT_RESTITUTION), debit: file(N.DEBIT), debitRestitution: file(N.DEBIT_RESTITUTION) },
        // ARCA suma cada restitución al total contrario; la app la resta del propio. El saldo es el mismo.
        expected: {
            debit: sum(N.DEBIT, 5).plus(sum(N.CREDIT_RESTITUTION, 3)).toFixed(2),
            credit: sum(N.CREDIT, 4).plus(sum(N.DEBIT_RESTITUTION, 5)).plus(annexI?.computable ?? 0).plus(input.creditArt91Applied).plus(turIvaVat()).toFixed(2),
        },
    };
}

type Determination = Record<"withholdings" | "perceptions" | "customsPerceptions" | "previousFreeBalance" | "previousTechnicalBalance"
    | "technicalReduction" | "technicalBalanceArca" | "technicalBalanceInFavor" | "balanceToPay" | "freeBalanceInFavor", Prisma.Decimal>;

/** Lo que se carga en el F.2051 y lo que debe mostrar su determinación. */
export function declarationPlan(files: { name: string; data: Uint8Array }[], info: { name: string; records?: number | null }[], d: Determination): FilingDeclaration {
    const taxes = (name: string, total: Prisma.Decimal) => {
        const found = files.find((f) => f.name === name);
        return { file: found ? { name, content: Buffer.from(found.data).toString("base64") } : null, count: info.find((f) => f.name === name)?.records ?? 0, total: total.toFixed(2) };
    };
    return {
        retentions: taxes(F2051_FILE_NAMES.RETENTIONS, d.withholdings),
        perceptions: taxes(F2051_FILE_NAMES.PERCEPTIONS, d.perceptions),
        customs: taxes(F2051_FILE_NAMES.CUSTOMS, d.customsPerceptions),
        previousFreeBalance: d.previousFreeBalance.toFixed(2), previousTechnicalBalance: d.previousTechnicalBalance.toFixed(2),
        technicalReduction: d.technicalReduction.toFixed(2),
        technicalBalanceArca: d.technicalBalanceArca.toFixed(2), technicalBalanceInFavor: d.technicalBalanceInFavor.toFixed(2),
        balanceToPay: d.balanceToPay.toFixed(2), freeBalanceInFavor: d.freeBalanceInFavor.toFixed(2),
        taxesTotal: d.withholdings.plus(d.perceptions).plus(d.customsPerceptions).toFixed(2),
    };
}

/** El servidor no confía en el robot: exige cada control esperado, con el importe ACTUAL de la app e igual en ARCA. */
export function comparisonMatches(lines: FilingLine[], plan: FilingPlan, { book, declaration }: { book: boolean; declaration: FilingDeclaration | null }): boolean {
    const expected = new Map<string, string>(!book ? [] : [
        ["Comprobantes de ventas", String(plan.sales?.records ?? 0)],
        ["Comprobantes de compras", String(plan.purchases?.records ?? 0)],
        ["Total del Débito Fiscal", plan.expected.debit],
        ["Total del Crédito Fiscal", plan.expected.credit],
    ]);
    if (book && plan.salesTurIva) expected.set("Ventas por TurIVA", String(plan.salesTurIva.records));
    if (book && plan.proration) expected.set("Crédito Fiscal Computable Global", plan.proration.global);
    if (declaration) {
        expected.set("Retenciones", declaration.retentions.total).set("Percepciones impositivas", declaration.perceptions.total);
        for (const [label, , app] of determinationRows(plan.expected, declaration)) expected.set(label, app);
    }
    if (!lines.every((line) => line.ok && line.app === line.arca)) return false;
    return [...expected].every(([label, app]) => lines.filter((line) => line.label === label && line.app === app).length === 1);
}

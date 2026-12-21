import "server-only";
import { Prisma } from "@prisma/client";
import { IVA_SIMPLE_FILE_NAMES } from "../vat-export/iva-simple-csv";
import { LID_FILE_NAMES } from "../vat-export/lid-writer";
import type { ArcaFilingTask, FilingBook, FilingFile } from "./filing-browser";

/** Renglón del cotejo entre la app y ARCA. */
export interface FilingLine { label: string; app: string; arca: string; ok: boolean; money?: boolean }

export type FilingPlan = Pick<ArcaFilingTask, "sales" | "purchases" | "annexI" | "art91" | "opening" | "expected">;

interface PlanInput {
    files: { name: string; data: Uint8Array }[];
    info: { name: string; records: number }[];
    creditProrationMode: string;
    adjustments: { regime: string; contributionsAmount: Prisma.Decimal; computableAmount: Prisma.Decimal }[];
    /** Art. 91: importe aplicado (hasta el débito), que es el que suma ARCA. */
    creditArt91Applied: Prisma.Decimal.Value;
}

/** Motivo por el que la carga automática todavía no admite el período; null si lo admite. */
export function filingUnsupported(input: { files: { name: string }[]; creditProrationMode: string }): string | null {
    if (input.creditProrationMode === "GLOBAL" || input.creditProrationMode === "DIRECT_AND_GLOBAL")
        return "El período usa prorrateo global y la pantalla «CF Computable Global» de ARCA todavía no está relevada. Cargá el paquete a mano.";
    if (input.files.some((f) => /_TURIVA_/.test(f.name)))
        return "El período tiene comprobantes TurIVA y esa pestaña de ARCA todavía no está relevada. Cargá el paquete a mano.";
    return null;
}

/** Lo que el robot carga y los totales que ARCA debe mostrar, sólo a partir de los archivos del paquete cerrado. */
export function filingPlan(input: PlanInput): FilingPlan {
    const file = (name: string): FilingFile | null => {
        const found = input.files.find((f) => f.name === name);
        return found ? { name, content: Buffer.from(found.data).toString("base64") } : null;
    };
    const book = (cbteName: string, aliquotsName: string): FilingBook | null => {
        const cbte = file(cbteName);
        return cbte && { cbte, aliquots: file(aliquotsName), records: input.info.find((f) => f.name === cbteName)?.records ?? 0 };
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
    const N = IVA_SIMPLE_FILE_NAMES;
    return {
        sales: book(LID_FILE_NAMES.SALES_GENERAL_VOUCHERS, LID_FILE_NAMES.SALES_GENERAL_ALIQUOTS),
        purchases: book(LID_FILE_NAMES.PURCHASES_GENERAL_VOUCHERS, LID_FILE_NAMES.PURCHASES_GENERAL_ALIQUOTS),
        annexI, art91: adjustment("LEY_27467_ART_91"),
        opening: { credit: file(N.CREDIT), creditRestitution: file(N.CREDIT_RESTITUTION), debit: file(N.DEBIT), debitRestitution: file(N.DEBIT_RESTITUTION) },
        // ARCA suma cada restitución al total contrario; la app la resta del propio. El saldo es el mismo.
        expected: {
            debit: sum(N.DEBIT, 5).plus(sum(N.CREDIT_RESTITUTION, 3)).toFixed(2),
            credit: sum(N.CREDIT, 4).plus(sum(N.DEBIT_RESTITUTION, 5)).plus(annexI?.computable ?? 0).plus(input.creditArt91Applied).toFixed(2),
        },
    };
}

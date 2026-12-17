import { createHash } from "node:crypto";
import { readIibbArchive } from "./asip";
import { type SirtacClient } from "./sirtac";
import { Prisma, type PrismaClient } from "@prisma/client";
import { raise, type ImportRowStatus } from "../tax-import/common";
import { IIBB_IMPORT_FORMATS, parseIibbDeductions, type IibbImportFormat, type IibbImportRow } from "./formats";

/**
 * Vista previa de la importación de deducciones de IIBB informadas por el fisco
 * (lib/iibb-import/formats). Función pura sobre lo ya leído: la confirmación la
 * vuelve a ejecutar BAJO el bloqueo del período y del cliente.
 *  - fecha fuera del mes del período -> REVISAR (se carga a mano si corresponde);
 *  - repetida dentro del archivo -> ERROR;
 *  - ya registrada para el cliente (cualquier período, misma jurisdicción e
 *    identidad; también si vino en el otro formato del mismo fisco) -> YA
 *    REGISTRADA; con otro importe -> REVISAR.
 */

export interface IibbImportPreview {
    format: IibbImportFormat | null;
    formatLabel: string | null;
    jurisdictionCode: string | null;
    rows: IibbImportRow[];
    fileErrors: string[];
    counts: Record<ImportRowStatus, number>;
    importableTotal: string;
    excludedTotal: string;
    fileSha256: string;
    token: string;
}

export interface RegisteredIibbDeduction {
    amount: Prisma.Decimal;
    period: string;
}

type Db = Pick<PrismaClient, "taxRecord"> | Prisma.TransactionClient;

const key = (jurisdictionCode: string, identity: string) => `${jurisdictionCode}|${identity}`;

/** Deducciones importadas ya registradas para el cliente, en cualquiera de sus períodos. */
export async function registeredIibbDeductions(db: Db, scope: { organizationId: string; clientId: string }): Promise<Map<string, RegisteredIibbDeduction>> {
    const rows = await db.taxRecord.findMany({
        where: { organizationId: scope.organizationId, importIdentity: { not: null }, period: { clientId: scope.clientId } },
        select: { jurisdictionCode: true, importIdentity: true, amount: true, period: { select: { month: true, year: true } } },
    });
    const out = new Map<string, RegisteredIibbDeduction>();
    for (const r of rows) {
        if (!r.jurisdictionCode || !r.importIdentity) continue;
        out.set(key(r.jurisdictionCode, r.importIdentity), {
            amount: new Prisma.Decimal(r.amount),
            period: `${String(r.period.month).padStart(2, "0")}/${r.period.year}`,
        });
    }
    return out;
}

export function buildIibbImportPreview(
    file: Uint8Array,
    period: { month: number; year: number; client?: SirtacClient },
    existing: ReadonlyMap<string, RegisteredIibbDeduction>,
    periodId: string,
    perceptionsOnly = false,
): IibbImportPreview {
    const parsed = file[0]===80 && file[1]===75 ? readIibbArchive(file,period) : parseIibbDeductions(file);
    const ym = `${period.year}-${String(period.month).padStart(2, "0")}`;
    const seen = new Set<string>();
    for (const r of parsed.rows) {
        if (r.status === "ERROR") continue;
        // Datos complementarios de AGIP o del comprobante no impiden
        // computar la recaudación identificada. Conservar la advertencia.
        if (r.status === "REVIEW" && r.amount && !r.amount.isZero() && r.identity &&
            r.messages.every(m => /^(coeficiente de jurisdicción|tipo de comprobante «Otros»)/.test(m))) r.status = "OK";
        if(perceptionsOnly && parsed.format?.startsWith("ASIP_") && r.type!=="PERCEPCION IIBB")
            raise(r,"REVIEW","Retención no seleccionada. Para incluirla, activá la opción y repetí la vista previa.");
        if (!r.date || r.date.slice(0, 7) !== ym) raise(r, "REVIEW", `fecha fuera del período ${String(period.month).padStart(2, "0")}/${period.year}: si corresponde computarla acá, cargala a mano`);
        if (!r.identity) { raise(r, "ERROR", "faltan datos para identificar la deducción"); continue; }
        const k = key(r.jurisdictionCode, r.identity);
        if (seen.has(k)) { raise(r, "ERROR", "repetida en el archivo"); continue; }
        seen.add(k);
        const at = existing.get(k);
        // El N° de liquidación no acredita por sí solo el N° de constancia del TXT.
        // Ante coincidencia entre ambas fuentes, no sumar dos veces sin revisar.
        if (!at && r.jurisdictionCode==="920" && r.agentCuit) {
            const alt = r.type==="SIRTAC" && r.voucherNumber
                ? "R|"+r.agentCuit+"|"+r.voucherNumber.replace(/^0+(?=\d)/,"").padStart(15,"0")
                : r.type==="RETENCION IIBB" && r.certificateNumber
                ? "SIRTAC|"+r.agentCuit+"|"+r.certificateNumber.replace(/^0+(?=\d)/,"") : null;
            if (alt && (parsed.format==="ASIP_DIU"||parsed.format==="ASIP_EXCEL") && existing.get(key("920",alt))?.amount.equals(r.amount!) && existing.get(key("920",alt))?.period===ym.slice(-2)+"/"+period.year) {
                r.status="DUPLICATE";
                r.messages.push("Ya importada desde otra descarga de Santa Cruz.");
            } else if (alt && existing.has(key("920",alt)))
                raise(r,"REVIEW","posible coincidencia entre SIRTAC y el TXT de Santa Cruz. Verificá la constancia antes de computarla");
        }
        if (at && (r.status as ImportRowStatus) !== "ERROR") {
            if (r.amount && r.amount.equals(at.amount)) {
                r.messages.unshift(`ya registrada para el cliente en el período ${at.period}: se omite`);
                r.status = "DUPLICATE";
            } else {
                raise(r, "REVIEW", `ya registrada en el período ${at.period} con otro importe (${at.amount.toFixed(2)}): revisar cuál corresponde; no se importa`);
            }
        }
    }
    const counts: Record<ImportRowStatus, number> = { OK: 0, DUPLICATE: 0, REVIEW: 0, ERROR: 0 };
    for (const r of parsed.rows) counts[r.status]++;
    const sum = (pred: (r: IibbImportRow) => boolean) => parsed.rows.filter((r) => pred(r) && r.amount).reduce((s, r) => s.plus(r.amount!), new Prisma.Decimal(0));
    const fileSha256 = createHash("sha256").update(file).digest("hex");
    const token = createHash("sha256")
        .update(JSON.stringify({ v: 2, perceptionsOnly, periodId, fileSha256, rows: parsed.rows.map((r) => [r.line, r.status, r.jurisdictionCode]), fileErrors: parsed.fileErrors }))
        .digest("hex");
    const meta = parsed.format ? IIBB_IMPORT_FORMATS[parsed.format] : null;
    return {
        format: parsed.format, formatLabel: meta?.label ?? null, jurisdictionCode: (parsed.format==="ASIP_SIFERE"||parsed.format==="SIRTAC_XLSX"||parsed.format==="SIFERE_SIRCREB"||parsed.format==="SIFERE_CONSULTAS") ? [...new Set(parsed.rows.map(r=>r.jurisdictionCode))].join(", ") : meta?.jurisdictionCode ?? null,
        rows: parsed.rows, fileErrors: parsed.fileErrors, counts,
        importableTotal: sum((r) => r.status === "OK").toFixed(2),
        excludedTotal: sum((r) => r.status !== "OK").toFixed(2),
        fileSha256, token,
    };
}

/** Descripción del registro importado (visible en Retenciones/Percepciones). */
export function iibbImportDescription(format: IibbImportFormat): string {
    return `Importada (${IIBB_IMPORT_FORMATS[format].label})`;
}

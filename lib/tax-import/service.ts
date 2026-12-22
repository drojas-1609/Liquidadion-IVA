import "server-only";
import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { F2051_VOUCHER_TYPE_CODES, isDateInPeriod, parseIsoDateOnly } from "../api-input";
import { parseMisRetencionesText } from "./mis-retenciones-text";
import { raise, type ImportRowStatus } from "./common";
import { parsePerceptionsCsv, type PerceptionRow } from "./perceptions-csv";
import { parseRetentionsCsv, type RetentionLayout, type RetentionRow } from "./retentions-csv";
import { registeredTaxIdentities, taxIdentityKey, type RegisteredTaxIdentity } from "../tax-identity";
import { sameVoucherNumber } from "../invoice-perceptions";

/**
 * Vista previa de la importación de retenciones o percepciones de IVA desde
 * las descargas de ARCA. Función pura sobre los datos ya leídos: la
 * confirmación la vuelve a ejecutar BAJO el bloqueo del período con las claves
 * existentes releídas.
 *  - fecha fuera del mes del período -> REVISAR (la app registra cada importe
 *    en el período de su fecha; otra imputación se carga a mano);
 *  - tipo de comprobante fuera de la tabla del F.2051 -> REVISAR;
 *  - importe sin decimales -> REVISAR salvo confirmación explícita de que son
 *    pesos enteros (`integerAmountsArePesos`);
 *  - ya registrada para el CLIENTE en cualquier período (misma clave que los
 *    índices únicos) -> YA CARGADA, indicando el período;
 *  - repetida dentro del archivo -> ERROR;
 *  - percepción con el mismo número e importe en otro mes del cliente -> REVISAR;
 *  - alguna fila ya es de OTRO cliente de la organización (registrada, o de una
 *    compra suya) -> se rechaza el archivo entero: es de un solo contribuyente.
 */

export type TaxImportKind = "PERCEPTIONS" | "RETENTIONS";
export type TaxImportRow = (PerceptionRow | (RetentionRow & { regimeCode: number | null })) & { kind: TaxImportKind; certificateNumber?: string | null; taxCode?: number | null };

export interface TaxImportPreview {
    kind: TaxImportKind;
    layout: RetentionLayout | "PERCEPTIONS_DOWNLOAD" | "MIS_RETENCIONES_TEXT" | null;
    rows: TaxImportRow[];
    fileErrors: string[];
    counts: Record<ImportRowStatus, number>;
    /** Sólo filas que se importan. Las demás quedan fuera de los totales. */
    importableTotal: string;
    /** Total de las filas que NO se importan (revisar / error / ya cargadas), para mostrarlas aparte. */
    excludedTotal: string;
    fileSha256: string;
    token: string;
    /** Percepciones: ninguna corresponde a una compra del cliente. El archivo no trae su CUIT: lo confirma quien importa. */
    ownerUnverified: boolean;
}

/** Lo ya cargado contra lo que se controla el archivo: ARCA no informa en él de qué contribuyente es. */
export interface ImportEvidence {
    /** Mismo concepto registrado en otro período del cliente o en otro cliente de la organización. */
    records: { ownClient: boolean; period: string; agentCuit: string | null; number: string | null; date: string; amount: Prisma.Decimal }[];
    /** Compras de los mismos agentes, del cliente y de los demás. */
    purchases: { ownClient: boolean; agentCuit: string | null; pointOfSale: number; number: number; date: string | null }[];
}

type Db = Pick<PrismaClient, "taxRecord" | "invoice"> | Prisma.TransactionClient;

const isoDay = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

/** Mismo número: sin guiones ni ceros a la izquierda, o el punto de venta y número del comprobante («00007-00012345») con otro relleno. */
function sameNumber(a: string | null, b: string | null): boolean {
    if (!a || !b) return false;
    const bare = (v: string) => v.replace(/[-\s]/g, "").replace(/^0+/, "");
    if (bare(a) === bare(b)) return true;
    const dashed = /^(\d{5})-(\d{8})$/.exec(b);
    return dashed !== null && sameVoucherNumber(a, Number(dashed[1]), Number(dashed[2]));
}

/** Vista previa con los controles de titular y de repetición entre períodos. En la confirmación, bajo el bloqueo. */
export async function taxImportPreview(
    db: Db, scope: { organizationId: string; clientId: string }, kind: TaxImportKind, file: Uint8Array,
    period: { month: number; year: number }, periodId: string, opts: { integerAmountsArePesos: boolean },
): Promise<TaxImportPreview> {
    const existing = await existingTaxKeys(db, scope, kind, period);
    const agents = [...new Set(buildTaxImportPreview(kind, file, period, existing, periodId, opts).rows.flatMap((r) => (r.agentCuit ? [r.agentCuit] : [])))];
    const { organizationId, clientId } = scope;
    const records = await db.taxRecord.findMany({
        where: { organizationId, periodId: { not: periodId }, agentCuit: { in: agents }, nature: kind === "RETENTIONS" ? "RETENTION" : "PERCEPTION", review: { not: "REJECTED" } },
        select: { agentCuit: true, voucherNumber: true, certificateNumber: true, date: true, amount: true, period: { select: { clientId: true, month: true, year: true } } },
    });
    const purchases = kind === "RETENTIONS" ? [] : await db.invoice.findMany({
        where: { organizationId, category: "PURCHASES", counterpartyDocNumber: { in: agents } },
        select: { clientId: true, counterpartyDocNumber: true, pointOfSale: true, number: true, voucherDate: true, date: true },
    });
    return buildTaxImportPreview(kind, file, period, existing, periodId, opts, {
        records: records.map((r) => ({
            ownClient: r.period.clientId === clientId, period: `${String(r.period.month).padStart(2, "0")}/${r.period.year}`, agentCuit: r.agentCuit,
            number: kind === "RETENTIONS" ? r.certificateNumber : r.voucherNumber, date: isoDay(r.date)!, amount: r.amount,
        })),
        purchases: purchases.map((i) => ({ ownClient: i.clientId === clientId, agentCuit: i.counterpartyDocNumber, pointOfSale: i.pointOfSale, number: i.number, date: isoDay(i.voucherDate ?? i.date) })),
    });
}

/** Identidades ya registradas para el cliente en cualquiera de sus períodos (lib/tax-identity). */
export async function existingTaxKeys(db: Db, scope: { organizationId: string; clientId: string }, kind: TaxImportKind, period:{year:number;month:number}): Promise<Map<string, RegisteredTaxIdentity>> {
    return registeredTaxIdentities(db, scope, [kind === "RETENTIONS" ? "RETENTION" : "PERCEPTION"], period);
}

/** Clave de identidad de una fila del archivo (misma composición que lo registrado). */
function rowIdentityKey(kind: TaxImportKind, r: TaxImportRow): string | null {
    return taxIdentityKey({
        nature: kind === "RETENTIONS" ? "RETENTION" : "PERCEPTION",
        regimeCode: r.regimeCode,
        agentCuit: r.agentCuit,
        voucherTypeCode: r.voucherTypeCode,
        voucherNumber: r.voucherNumber,
        certificateNumber: kind === "RETENTIONS" ? (r.certificateNumber ?? null) : null,
        customsDocument: null,
    });
}

export function buildTaxImportPreview(
    kind: TaxImportKind,
    file: Uint8Array,
    period: { month: number; year: number },
    existing: ReadonlyMap<string, RegisteredTaxIdentity>,
    periodId: string,
    opts: { integerAmountsArePesos: boolean },
    evidence: ImportEvidence = { records: [], purchases: [] },
): TaxImportPreview {
    const text = parseMisRetencionesText(file, kind);
    const ret = !text && kind === "RETENTIONS" ? parseRetentionsCsv(file) : null;
    const parsed = text ?? ret ?? parsePerceptionsCsv(file);
    const layout = parsed.fileErrors.length ? null : text ? "MIS_RETENCIONES_TEXT" : ret ? ret.layout : "PERCEPTIONS_DOWNLOAD";
    const rows: TaxImportRow[] = parsed.rows.map((r) => ({ ...r, kind }));
    const seen = new Set<string>();
    let foreign = 0, ownPurchases = 0;
    for (const r of rows) {
        if (r.status === "ERROR") continue;
        if (r.status === "REVIEW" && r.messages.every(m=>/^el (segundo|tercer) campo vale/.test(m))) r.status = "OK";
        const date = r.date ? parseIsoDateOnly(r.date) : null;
        if (!date || !isDateInPeriod(date, period)) raise(r, "REVIEW", `fecha fuera del período ${String(period.month).padStart(2, "0")}/${period.year}: si corresponde computarla acá, cargala a mano`);
        if (r.voucherTypeCode !== null && !F2051_VOUCHER_TYPE_CODES.includes(r.voucherTypeCode)) raise(r, "REVIEW", `tipo de comprobante ${r.voucherTypeCode} fuera de la tabla del F.2051`);
        if (r.integerAmount && !opts.integerAmountsArePesos) raise(r, "REVIEW", "importe sin decimales: confirmá que son pesos enteros (la descarga no lo indica)");
        // Con los datos de identidad validados por el lector la clave siempre existe; sin ella, la línea.
        const k = rowIdentityKey(kind, r) ?? `L${r.line}`;
        if (seen.has(k)) raise(r, "ERROR", kind === "RETENTIONS" ? "certificado repetido en el archivo" : "percepción repetida en el archivo");
        seen.add(k);
        const number = kind === "RETENTIONS" ? (r.certificateNumber ?? null) : r.voucherNumber;
        const twins = evidence.records.filter((o) => o.agentCuit === r.agentCuit && sameNumber(number, o.number) && r.amount?.equals(o.amount));
        const bought = evidence.purchases.filter((i) => i.agentCuit === r.agentCuit && sameVoucherNumber(r.voucherNumber, i.pointOfSale, i.number));
        if (bought.some((i) => i.ownClient)) ownPurchases++;
        else if (twins.some((o) => !o.ownClient && o.date === r.date) || bought.some((i) => i.date === r.date)) foreign++;
        const at = existing.get(k);
        // Percepción con el mismo número e importe en otro mes: no se computa dos veces.
        const registeredHere = at !== undefined && (at.period === `${String(period.month).padStart(2, "0")}/${period.year}` || at.date === r.date);
        const earlier = kind === "PERCEPTIONS" && !registeredHere ? twins.find((o) => o.ownClient) : undefined;
        if (earlier && (r.status as ImportRowStatus) !== "ERROR") {
            raise(r, "REVIEW", `ya computada en el período ${earlier.period} con el mismo número e importe: no se importa`);
            continue;
        }
        if ((r.status as ImportRowStatus) !== "ERROR" && at !== undefined) {
            // Misma identidad: es la misma retención o percepción. Si el importe o la
            // fecha difieren, no se descarta como duplicada: queda para revisar.
            const sameAmount = r.amount !== null && r.amount.equals(at.amount);
            const sameDate = r.date === at.date;
            const label = String(period.month).padStart(2,"0")+"/"+period.year;
            if (kind === "PERCEPTIONS" && at.period !== label && r.date && at.date.slice(0,7) !== r.date.slice(0,7)) {
                r.messages.push("Referencia repetida en "+at.period+" ($"+at.amount.toFixed(2)+"). Se conserva cada mes por separado.");
            } else if (sameAmount && sameDate) {
                r.messages.unshift(`ya registrada para el cliente en el período ${at.period}: se omite`);
                r.status = "DUPLICATE";
            } else {
                raise(r, "REVIEW", `ya registrada para el cliente en el período ${at.period} con ${sameAmount ? "otra fecha" : "otro importe"} (${sameAmount ? at.date : at.amount.toFixed(2)}): revisar cuál corresponde; no se importa`);
            }
        }
    }
    const counts: Record<ImportRowStatus, number> = { OK: 0, DUPLICATE: 0, REVIEW: 0, ERROR: 0 };
    for (const r of rows) counts[r.status]++;
    const sumOf = (pred: (r: TaxImportRow) => boolean) => rows.filter((r) => pred(r) && r.amount).reduce((s, r) => s.plus(r.amount!), new Prisma.Decimal(0));
    if (foreign > 0) parsed.fileErrors.push(`El archivo no es de este cliente: ${foreign} de ${rows.length} ya figuran en otro cliente del estudio (mismo agente, número y fecha). No se importa nada. Si el archivo es de este cliente, corregí primero la carga del otro.`);
    const fileSha256 = createHash("sha256").update(file).digest("hex");
    const token = createHash("sha256")
        .update(JSON.stringify({ v: 2, kind, periodId, fileSha256, integer: opts.integerAmountsArePesos, rows: rows.map((r) => [r.line, r.status]), fileErrors: parsed.fileErrors }))
        .digest("hex");
    return {
        kind, layout, rows, fileErrors: parsed.fileErrors, counts,
        importableTotal: sumOf((r) => r.status === "OK").toFixed(2),
        excludedTotal: sumOf((r) => r.status !== "OK").toFixed(2),
        fileSha256, token,
        ownerUnverified: kind === "PERCEPTIONS" && counts.OK > 0 && ownPurchases === 0,
    };
}

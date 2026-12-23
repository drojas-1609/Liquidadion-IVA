import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { PDFDocument } from "pdf-lib";
import { filedDeclaration } from "./arca-sync/filing";
import { recordAudit } from "./auth/audit";
import { ConflictError, NotFoundError, ValidationError } from "./auth/errors";
import { lastCuitDigit, monthDueDates, SCHEDULES } from "./calendar/arca-due-dates";
import { hasHolidayCalendar, isoDate } from "./calendar/holidays";
import type { Amounts } from "./filing-check";
import { readFiling } from "./filing-pdf";
import { formatMoney } from "./format";
import { JURISDICTIONS } from "./iibb/jurisdictions";
import prisma from "./prisma";
import { withReceiptLink } from "./receipt-link";
import { writeZip, type ZipEntry } from "./vat-export/zip";

/**
 * Aviso al cliente de una declaración presentada (IVA o IIBB), con sus comprobantes en un solo PDF.
 * La app sólo lo prepara: Dero Gestión, en la Mac del estudio, lo retira por el canal firmado, lo manda
 * por mail y WhatsApp con su propia configuración e informa el resultado.
 */
export type DispatchTax = "IVA" | "IIBB";
export type DispatchResult = { channel: "mail" | "whatsapp"; ok: boolean; detail: string };
type Scope = { organizationId: string; periodId: string };

/** Netlify responde hasta 6 MB y el PDF viaja en base64. */
export const MAX_DISPATCH_PDF = 4_000_000;
const OPEN = ["PENDING", "TAKEN"];

/** Dero Gestión pertenece a un único estudio. */
export const dispatchEnabled = (organizationId: string) => !!process.env.DERO_SALES_KEY && process.env.DERO_ORG_ID === organizationId;

export const money = (value: string) => `$${formatMoney(value)}`;
/** Hoy en Argentina, AAAA-MM-DD. */
export const today = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
const positive = (value: string | undefined) => Number(value) > 0;
/** «PÉREZ ANA» → «Pérez Ana»; las siglas societarias quedan como están. */
export const personName = (name: string) => name !== name.toUpperCase() ? name
    : name.toLowerCase().replace(/\S+/g, (word) => /^(s\.?r\.?l|s\.?a\.?s?|s\.?h|s\.?c\.?s?)\.?$/.test(word) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1));

export function ivaBalance(values: Record<string, string>, due: string | null, today: string): string {
    const day = due?.split("-").reverse().join("/");
    const favor = [["un saldo técnico a favor", values["IVA técnico a favor"]], ["un saldo de libre disponibilidad", values["IVA libre"]]].filter(([, value]) => positive(value));
    return [
        positive(values["IVA a pagar"]) ? `El saldo a pagar es de ${money(values["IVA a pagar"])}${due ? `, ${due < today ? "que venció" : "con vencimiento"} el ${day}` : ""}.` : "No tenés saldo a pagar.",
        ...(favor.length ? [`Te quedó ${favor.map(([label, value]) => `${label} de ${money(value)}`).join(" y ")}.`] : []),
    ].join(" ");
}

/** Saldos por jurisdicción: { "920 a pagar": "10.00", "920 a favor": "0.00" }. */
export function iibbBalance(values: Record<string, string>): string {
    const codes = [...new Set(Object.keys(values).map((key) => key.slice(0, 3)))];
    const balance = (code: string) => positive(values[`${code} a pagar`]) ? ["a pagar", values[`${code} a pagar`]] : positive(values[`${code} a favor`]) ? ["a favor", values[`${code} a favor`]] : null;
    if (codes.length === 1) {
        const found = balance(codes[0]);
        return !found ? "No tenés saldo a pagar." : found[0] === "a pagar" ? `El saldo a pagar es de ${money(found[1])}.` : `No tenés saldo a pagar. Te quedó un saldo a favor de ${money(found[1])}.`;
    }
    return "\n" + codes.map((code) => {
        const found = balance(code), name = JURISDICTIONS.find((j) => j.code === code)?.name ?? code;
        return `• ${name}: ${found ? `saldo ${found[0]} de ${money(found[1])}` : "sin saldo"}`;
    }).join("\n");
}

/** Vencimiento de IVA del período; sin feriados cargados para ese año no se informa una fecha. */
export function vatDue(cuit: string, year: number, month: number): string | null {
    const y = month === 12 ? year + 1 : year, digit = lastCuitDigit(cuit);
    if (digit === null || !hasHolidayCalendar(y)) return null;
    return isoDate(monthDueDates("IVA", y, month === 12 ? 1 : month + 1)[SCHEDULES.IVA.groups.findIndex((group) => group.digits.includes(digit))]);
}

const FILE_NAME = { F2051: "acuse-declaracion", FORM: "formulario-declaracion", BOOK: "acuse-libro-iva", BOOKFORM: "formulario-libro-iva" };
const ATTACHED = { F2051: "Acuse de la declaración", FORM: "Formulario de la declaración (F.2051)", BOOK: "Acuse del Libro IVA", BOOKFORM: "Formulario del Libro IVA (F.2083)" };

/** Arma el aviso sin guardar nada. IVA: con lo que presentó la app o, si se presentó a mano, con los PDF subidos. IIBB: con el PDF presentado. Los PDF se controlan contra el cliente y el período. */
export async function draftDispatch(scope: Scope, tax: DispatchTax, uploads: Uint8Array[] = []) {
    const period = await prisma.period.findFirst({
        where: { id: scope.periodId, organizationId: scope.organizationId },
        select: { year: true, month: true, iibbPosition: { select: { filedBalanceDgr: true, filedBalanceTaxpayer: true } },
            client: { select: { name: true, cuit: true, iibbRegistration: true, jurisdictions: { select: { jurisdictionCode: true } } } } },
    });
    if (!period) throw new NotFoundError();
    const { client, year, month } = period, label = `${String(month).padStart(2, "0")}/${year}`, yyyymm = `${year}${String(month).padStart(2, "0")}`;
    let sources: Source[], balance: string, attached: string[], missing: string[] = [];
    if (uploads.length > 5 || uploads.reduce((total, file) => total + file.length, 0) > MAX_DISPATCH_PDF || uploads.some((file) => new TextDecoder("latin1").decode(file.slice(0, 5)) !== "%PDF-"))
        throw new ValidationError("Elegí hasta 5 PDF, de 4 MB en total.", "pdf");
    if (tax === "IVA" && uploads.length) {
        let values: Amounts = {};
        for (const file of uploads) {
            const read = await readFiling(file, { tax, period: yyyymm, cuit: client.cuit, cm: false, codes: [] }).catch(() => ({ values: {} as Amounts, error: undefined }));
            if (read.error) throw new ValidationError(read.error, "pdf");
            if (Object.keys(read.values).length) values = read.values;
        }
        if (!Object.keys(values).length) {
            // El cierre ya cotejó los saldos presentados.
            const closed = await prisma.periodLiquidationVersion.findFirst({ where: { ...scope, supersededAt: null }, select: { summary: true } });
            values = (closed?.summary as { filing?: { values?: Amounts } } | undefined)?.filing?.values ?? {};
        }
        if (!values["IVA a pagar"]) throw new ValidationError("No se pudieron leer los saldos. Incluí el formulario F.2051 presentado.", "pdf");
        sources = uploads.map((data, i) => ({ name: `IVA-${yyyymm}-presentado-${i + 1}.pdf`, data }));
        attached = [uploads.length === 1 ? "El PDF que elegiste" : `Los ${uploads.length} PDF que elegiste`];
        balance = ivaBalance(values, vatDue(client.cuit, year, month), today());
    } else if (tax === "IVA") {
        const filed = await filedDeclaration(scope);
        const receipts = await prisma.arcaFilingReceipt.findMany({ where: { ...scope, kind: { in: Object.keys(ATTACHED) } }, select: { kind: true, content: true } });
        const kinds = (Object.keys(ATTACHED) as Array<keyof typeof ATTACHED>).map((kind) => ({ kind, content: receipts.find((r) => r.kind === kind)?.content }));
        if (!filed || !kinds.slice(0, 2).every((k) => k.content)) throw new ConflictError("Faltan el acuse o el formulario de la declaración presentada. Descargalos de ARCA o, si la presentaste a mano, elegí los PDF.");
        sources = kinds.flatMap((k) => k.content ? [{ name: `IVA-${yyyymm}-${FILE_NAME[k.kind]}.pdf`, data: new Uint8Array(k.content) }] : []);
        attached = kinds.filter((k) => k.content).map((k) => ATTACHED[k.kind]);
        missing = kinds.filter((k) => !k.content).map((k) => ATTACHED[k.kind]);
        balance = ivaBalance(filed.values, vatDue(client.cuit, year, month), today());
    } else {
        const upload = uploads[0];
        if (uploads.length !== 1) throw new ValidationError("Elegí el PDF de la declaración presentada, de hasta 4 MB.", "pdf");
        const codes = client.jurisdictions.map((j) => j.jurisdictionCode), cm = client.iibbRegistration === "CONVENIO_MULTILATERAL";
        const read = await readFiling(upload, { tax, period: yyyymm, cuit: client.cuit, cm, codes }).catch(() => ({ values: {} as Record<string, string>, error: undefined }));
        if (read.error) throw new ValidationError(read.error, "pdf");
        const filed = period.iibbPosition;
        let values = read.values;
        if (!Object.keys(values).length && !cm && codes.length === 1 && filed && (filed.filedBalanceDgr || filed.filedBalanceTaxpayer))
            values = { [`${codes[0]} a pagar`]: (filed.filedBalanceDgr ?? 0).toString(), [`${codes[0]} a favor`]: (filed.filedBalanceTaxpayer ?? 0).toString() };
        if (!Object.keys(values).length) throw new ValidationError("No se pudieron leer los saldos del PDF. Cargá los totales en «DDJJ presentada» de la posición de IIBB y volvé a intentar.", "pdf");
        sources = [{ name: `IIBB-${yyyymm}-declaracion.pdf`, data: upload }];
        attached = ["Declaración jurada presentada"];
        balance = iibbBalance(values);
    }
    const what = tax === "IVA" ? "IVA" : "Ingresos Brutos";
    const subject = `Declaración jurada de ${what} ${label} — Dero Company`;
    const message = `Hola ${personName(client.name.trim())}:\n\nTe informamos que presentamos la declaración jurada de ${what} de ${label}. ${balance}\n\nAdjuntamos los comprobantes.\n\nDero Company`;
    // Lo que se confirma es exactamente lo que se vio: texto y archivos.
    const digest = createHash("sha256").update(JSON.stringify([subject, message, sources.map((source) => createHash("sha256").update(source.data).digest("hex"))])).digest("hex");
    return { subject, message, attached, missing, digest, sources, fileName: `${tax}-${yyyymm}-comprobantes` };
}

type Source = ZipEntry;

/**
 * Un solo PDF con todo lo que se puede unir. ARCA protege los del Libro IVA contra modificaciones: esos van aparte,
 * tal como los emitió. Con más de un archivo viajan en un ZIP que Dero Gestión abre: al cliente le llegan los PDF.
 */
export async function bundle(fileName: string, sources: Source[]): Promise<{ fileName: string; content: Buffer<ArrayBuffer> }> {
    if (sources.length === 1) return { fileName: `${fileName}.pdf`, content: Buffer.from(sources[0].data) };
    const target = await PDFDocument.create(), apart: Source[] = [];
    for (const source of sources) {
        const pages = await PDFDocument.load(source.data).then((from) => target.copyPages(from, from.getPageIndices())).catch(() => null);
        if (pages) pages.forEach((page) => target.addPage(page)); else apart.push(source);
    }
    const files = target.getPages().length ? [{ name: `${fileName}.pdf`, data: await target.save() }, ...apart] : apart;
    return files.length === 1 ? { fileName: files[0].name, content: Buffer.from(files[0].data) } : { fileName: `${fileName}.zip`, content: Buffer.from(writeZip(files, new Date())) };
}

/** Deja el aviso listo para que lo retire Dero Gestión. `again`: ya se envió antes y el usuario quiere repetirlo. */
export async function createDispatch(scope: Scope, clientId: string, actorProfileId: string, tax: DispatchTax, digest: string, again: boolean, uploads: Uint8Array[] = []) {
    if (!dispatchEnabled(scope.organizationId)) throw new ConflictError("El envío con Dero Gestión no está configurado para este estudio.");
    const { sources, subject, message, fileName: base, digest: current } = await draftDispatch(scope, tax, uploads);
    if (digest !== current) throw new ConflictError("Los datos cambiaron desde que viste el mensaje. Volvé a revisarlo.");
    const { fileName, content } = await bundle(base, sources);
    if (content.length > MAX_DISPATCH_PDF) throw new ConflictError("Los comprobantes juntos superan 4 MB. Envialos a mano.");
    const sha256 = createHash("sha256").update(content).digest("hex");
    try {
        await prisma.$transaction(async (tx) => {
            if (!again && await tx.clientDispatch.count({ where: { ...scope, tax, kind: "FILING", status: "DONE" } })) throw new ConflictError("Este aviso ya se envió. Confirmá que querés enviarlo otra vez.");
            await tx.clientDispatch.create({ data: { ...scope, clientId, tax, subject, message, fileName, content, sha256, createdById: actorProfileId } });
            await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId, action: "client.dispatch.create", targetType: "Period", targetId: scope.periodId, metadata: { periodId: scope.periodId, clientId, tax, kind: "FILING", sha256 } });
        });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("Ya hay un envío en curso para este período.");
        throw error;
    }
}

/** Sólo mientras Dero Gestión no lo retiró. */
export async function cancelDispatch(scope: Scope, clientId: string, actorProfileId: string, tax: DispatchTax) {
    await prisma.$transaction(async (tx) => {
        const { count } = await tx.clientDispatch.updateMany({ where: { ...scope, tax, kind: "FILING", status: "PENDING" }, data: { status: "CANCELLED" } });
        if (!count) throw new ConflictError("Dero Gestión ya retiró este envío: no se puede cancelar.");
        await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId, action: "client.dispatch.cancel", targetType: "Period", targetId: scope.periodId, metadata: { periodId: scope.periodId, clientId, tax } });
    });
}

export const lastDispatch = (scope: Scope, tax: DispatchTax) => prisma.clientDispatch.findFirst({
    where: { ...scope, tax, kind: "FILING", status: { not: "CANCELLED" } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { status: true, results: true, createdAt: true },
});

// ---- Canal de Dero Gestión ----

/** El más viejo sin retirar. No cambia el estado: recién lo hace `takeDispatch`, cuando Dero Gestión ya lo guardó. */
export async function nextDispatch(organizationId: string) {
    const found = await prisma.clientDispatch.findFirst({
        where: { organizationId, status: "PENDING" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, tax: true, subject: true, message: true, fileName: true, sha256: true, content: true, period: { select: { client: { select: { cuit: true } } } } },
    });
    if (!found) return null;
    const { period, content, ...rest } = found;
    return { ...rest, message: withReceiptLink(rest.message), cuit: period.client.cuit.replace(/\D/g, ""), content: Buffer.from(content).toString("base64") };
}

/** Repetirlo no cambia nada. `false`: se canceló y no se debe enviar. */
export async function takeDispatch(organizationId: string, id: string) {
    await prisma.clientDispatch.updateMany({ where: { id, organizationId, status: "PENDING" }, data: { status: "TAKEN" } });
    return await prisma.clientDispatch.count({ where: { id, organizationId, status: { in: ["TAKEN", "DONE"] } } }) === 1;
}

export async function reportDispatch(organizationId: string, id: string, results: DispatchResult[], done: boolean) {
    const { count } = await prisma.clientDispatch.updateMany({ where: { id, organizationId, status: { in: ["TAKEN", "DONE"] } }, data: { results: results as unknown as Prisma.InputJsonValue, ...(done && { status: "DONE" }) } });
    return count === 1;
}

export const isOpenDispatch = (status: string | undefined) => OPEN.includes(status ?? "");

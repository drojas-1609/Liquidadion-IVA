import "server-only";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { PDFDocument } from "pdf-lib";
import { MissingGlobalProrationCoefficientError } from "./invoice-model";
import { FiledIibbMismatchError, UnbalancedEntryError } from "./accounting/journal";
import { buildPeriodEntry, JournalAccountError, periodSourceKey, saveJournalEntry } from "./accounting/journal-service";
import { paymentFields } from "./accounting/payment-pdf";
import { recordAudit } from "./auth/audit";
import { AuthError, ConflictError, NotFoundError, ValidationError } from "./auth/errors";
import { pdfRows } from "./bank-statements/pdf-rows";
import { dispatchEnabled, money, personName, today, vatDue, type DispatchTax } from "./client-dispatch";
import { sum } from "./decimal";
import { formatMoney } from "./format";
import prisma from "./prisma";
import { receiptMark } from "./receipt-link";

/**
 * Pago de las declaraciones con saldo: qué falta (VEP o comprobante), avisos al cliente y comprobantes que él sube.
 * La deuda es el asiento de IVA o IIBB del período cerrado menos los pagos vinculados.
 */
const ENTRY = { IVA: "VAT_POSITION", IIBB: "IIBB_POSITION" } as const;
const ROLE = { IVA: "VAT_PAYABLE", IIBB: "IIBB_PAYABLE" } as const;
const NAME = { IVA: "IVA", IIBB: "Ingresos Brutos" } as const;
const TAXES = ["IVA", "IIBB"] as const;
export type DueNotice = "VEP" | "REMINDER";
export interface DueScope { organizationId: string; periodId: string; clientId: string }
/** Mismo tope que «Registrar pago con PDF». */
export const MAX_RECEIPT = 3_000_000;
const AUTO_DAYS = 3;

const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const day = (date: Date) => date.toISOString().slice(0, 10);
const dmy = (iso: string) => iso.split("-").reverse().join("/");

export interface DueRow {
    periodId: string; clientId: string; clientName: string; tax: DispatchTax; period: string; pending: string;
    dueDate: string | null; hasVep: boolean; reminded: boolean;
    uploads: { id: string; date: string }[];
    last: { kind: string; status: string; date: string; ok: boolean } | null;
}

/** Declaraciones de períodos cerrados con saldo sin pagar, la que vence antes primero. */
export async function pendingDues(organizationId: string, client: Prisma.ClientWhereInput): Promise<DueRow[]> {
    const entries = await prisma.journalEntry.findMany({
        where: { organizationId, ledger: "HISTORIC", kind: { in: Object.values(ENTRY) }, client: { is: client }, periodId: { not: null } },
        select: {
            kind: true, periodId: true, clientId: true, client: { select: { name: true, cuit: true } },
            lines: { where: { account: { role: { in: Object.values(ROLE) } } }, select: { credit: true, account: { select: { role: true } } } },
            settlements: { select: { amount: true, backup: { select: { sha256: true } } } },
        },
    });
    const periods = await prisma.period.findMany({ where: { organizationId, status: "CLOSED", id: { in: entries.flatMap((e) => e.periodId ?? []) } }, select: { id: true, month: true, year: true } });
    const open = entries.flatMap((entry) => {
        const period = periods.find((p) => p.id === entry.periodId);
        const tax = TAXES.find((t) => ENTRY[t] === entry.kind)!;
        const pending = sum(entry.lines.filter((l) => l.account.role === ROLE[tax]).map((l) => l.credit)).minus(sum(entry.settlements.map((s) => s.amount)));
        return period && pending.gt(0) ? [{ ...entry, periodId: period.id, period, tax, pending }] : [];
    });
    const periodId = { in: open.map((o) => o.periodId) };
    const [dues, notices] = await Promise.all([
        prisma.taxDue.findMany({
            where: { organizationId, periodId },
            select: { periodId: true, tax: true, dueDate: true, vepSha256: true, remindedAt: true, settledAt: true, uploads: { where: { discardedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true, sha256: true, createdAt: true } } },
        }),
        prisma.clientDispatch.findMany({ where: { organizationId, periodId, kind: { not: "FILING" }, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, select: { periodId: true, tax: true, kind: true, status: true, results: true, createdAt: true } }),
    ]);
    return open.flatMap((o): DueRow[] => {
        const due = dues.find((d) => d.periodId === o.periodId && d.tax === o.tax);
        if (due?.settledAt) return [];
        const registered = new Set(o.settlements.map((s) => s.backup.sha256));
        const last = notices.find((n) => n.periodId === o.periodId && n.tax === o.tax);
        return [{
            periodId: o.periodId, clientId: o.clientId, clientName: o.client.name, tax: o.tax, period: `${String(o.period.month).padStart(2, "0")}/${o.period.year}`, pending: o.pending.toFixed(2),
            dueDate: due?.dueDate ? day(due.dueDate) : o.tax === "IVA" ? vatDue(o.client.cuit, o.period.year, o.period.month) : null,
            hasVep: !!due?.vepSha256, reminded: !!due?.remindedAt,
            uploads: (due?.uploads ?? []).filter((u) => !registered.has(u.sha256)).map((u) => ({ id: u.id, date: u.createdAt.toISOString() })),
            last: last ? { kind: last.kind, status: last.status, date: last.createdAt.toISOString(), ok: last.status !== "DONE" || (last.results as { ok: boolean }[]).some((r) => r.ok) } : null,
        }];
    }).sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.clientName.localeCompare(b.clientName));
}

async function pendingDue(scope: DueScope, tax: DispatchTax): Promise<DueRow> {
    const row = (await pendingDues(scope.organizationId, { id: scope.clientId })).find((r) => r.periodId === scope.periodId && r.tax === tax);
    if (!row) throw new ConflictError("Esta declaración ya no tiene saldo pendiente.");
    return row;
}

/** Al cerrar: asientos de IVA e IIBB y seguimiento del pago. Nunca impide el cierre; devuelve lo que hay que revisar. */
export async function registerClosing(scope: DueScope, profileId: string): Promise<string[]> {
    const { organizationId, periodId, clientId } = scope;
    const period = await prisma.period.findFirst({ where: { id: periodId, organizationId }, select: { month: true, year: true, client: { select: { condition: true, iibbRegistration: true, cuit: true } } } });
    if (!period) return [];
    const { client, month, year } = period, notices: string[] = [];
    if (client.iibbRegistration === "CONVENIO_MULTILATERAL") notices.push("Ingresos Brutos: con Convenio Multilateral el asiento se genera desde el libro diario.");
    for (const tax of TAXES) {
        if (tax === "IVA" ? client.condition !== "Responsable Inscripto" : client.iibbRegistration !== "LOCAL") continue;
        try {
            await prisma.$transaction(async (tx) => {
                const sourceKey = periodSourceKey(ENTRY[tax], periodId);
                const previous = await tx.journalEntry.findUnique({ where: { clientId_sourceKey: { clientId, sourceKey } }, select: { number: true } });
                if (previous && await tx.auditLog.count({ where: { organizationId, action: "journal.entry_update", targetId: clientId, metadata: { path: ["number"], equals: previous.number } } }))
                    throw new JournalAccountError(`el asiento N.º ${previous.number} se modificó a mano y no se reemplazó.`, "periodId");
                const draft = await buildPeriodEntry(tx, { organizationId, periodId }, ENTRY[tax], { month, year });
                if (!draft?.lines.length) return;
                const saved = await saveJournalEntry(tx, { organizationId, clientId, profileId }, draft, { periodId, sourceKey });
                await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "journal.entry_generate", targetType: "Period", targetId: periodId, metadata: { kind: ENTRY[tax], number: saved.number, replaced: saved.replaced } });
                if (!sum(draft.lines.filter((l) => l.role === ROLE[tax]).map((l) => l.credit)).gt(0)) return;
                const due = tax === "IVA" ? vatDue(client.cuit, year, month) : null;
                await tx.taxDue.upsert({ where: { periodId_tax: { periodId, tax } }, create: { ...scope, tax, dueDate: due && new Date(due), createdById: profileId }, update: { settledAt: null } });
            }, { timeout: 20_000, maxWait: 5_000 });
        } catch (error) {
            const known = error instanceof JournalAccountError || error instanceof UnbalancedEntryError || error instanceof FiledIibbMismatchError || error instanceof AuthError;
            if (!known && !(error instanceof MissingGlobalProrationCoefficientError)) console.error("[cierre] asiento no registrado", tax, error instanceof Error ? error.name : "");
            notices.push(`Asiento de ${NAME[tax]} sin registrar: ${known ? (error as Error).message : error instanceof MissingGlobalProrationCoefficientError ? "falta el coeficiente de prorrateo." : "generalo desde el libro diario."}`);
        }
    }
    return notices;
}

async function change(scope: DueScope, profileId: string, tax: DispatchTax, what: string, data: Prisma.TaxDueUncheckedUpdateInput) {
    await prisma.$transaction(async (tx) => {
        await tx.taxDue.upsert({ where: { periodId_tax: { periodId: scope.periodId, tax } }, create: { ...scope, tax, createdById: profileId, ...data } as Prisma.TaxDueUncheckedCreateInput, update: data });
        await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: profileId, action: "tax.due.update", targetType: "Period", targetId: scope.periodId, metadata: { periodId: scope.periodId, clientId: scope.clientId, tax, change: what } });
    });
}

/** Guarda el VEP o la boleta. Devuelve un aviso si el importe que se lee no es el saldo. */
export async function saveVep(scope: DueScope, profileId: string, tax: DispatchTax, pdf: Uint8Array, dueDate: string): Promise<string | null> {
    if (!/^20\d\d-\d\d-\d\d$/.test(dueDate) || Number.isNaN(Date.parse(dueDate)) || day(new Date(dueDate)) !== dueDate) throw new ValidationError("Revisá la fecha de vencimiento.", "dueDate");
    if (pdf.length > MAX_RECEIPT || new TextDecoder("latin1").decode(pdf.slice(0, 5)) !== "%PDF-") throw new ValidationError("Elegí un PDF de hasta 3 MB.", "pdf");
    const row = await pendingDue(scope, tax);
    // pdfRows puede quedarse con el buffer: se le pasa una copia.
    const text = await pdfRows(Uint8Array.from(pdf)).then((rows) => rows.map((r) => r.text).join(" ")).catch(() => "");
    const { cuit, amount } = paymentFields(text);
    const client = await prisma.client.findFirstOrThrow({ where: { id: scope.clientId, organizationId: scope.organizationId }, select: { cuit: true } });
    if (cuit && cuit !== client.cuit.replace(/\D/g, "")) throw new ValidationError("El CUIT del PDF no es el de este cliente.", "pdf");
    await change(scope, profileId, tax, "vep", { vep: Buffer.from(pdf), vepSha256: sha(pdf), dueDate: new Date(dueDate), remindedAt: null });
    return amount && Number(amount) !== Number(row.pending) ? `El PDF dice $${formatMoney(amount)} y el saldo es $${formatMoney(row.pending)}. Revisalo antes de enviarlo.` : null;
}

export async function settleDue(scope: DueScope, profileId: string, tax: DispatchTax) {
    await pendingDue(scope, tax);
    await change(scope, profileId, tax, "settled", { settledAt: new Date() });
}

const ownUpload = (scope: DueScope, id: string) => ({ id, due: { is: { periodId: scope.periodId, organizationId: scope.organizationId } } });
export async function readUpload(scope: DueScope, id: string): Promise<Uint8Array> {
    const found = await prisma.taxReceiptUpload.findFirst({ where: ownUpload(scope, id), select: { content: true } });
    if (!found) throw new NotFoundError();
    return found.content;
}
export async function discardUpload(scope: DueScope, profileId: string, tax: DispatchTax, id: string) {
    const { count } = await prisma.taxReceiptUpload.updateMany({ where: { ...ownUpload(scope, id), discardedAt: null }, data: { discardedAt: new Date() } });
    if (!count) throw new NotFoundError();
    await change(scope, profileId, tax, "discard", {});
}

/** Texto y adjunto del aviso. El VEP cargado va siempre, también en el recordatorio. */
export async function draftNotice(scope: DueScope, profileId: string, tax: DispatchTax, kind: DueNotice) {
    const row = await pendingDue(scope, tax);
    // Los períodos cerrados antes de este módulo todavía no tienen seguimiento: se crea para armar el enlace.
    const due = await prisma.taxDue.upsert({ where: { periodId_tax: { periodId: scope.periodId, tax } }, create: { ...scope, tax, createdById: profileId }, update: {}, select: { id: true, vep: true } });
    if (kind === "VEP" && !due.vep) throw new ConflictError("Cargá primero el VEP o la boleta de pago.");
    const what = `${NAME[tax]} de ${row.period}`, late = row.dueDate !== null && row.dueDate < today();
    const when = row.dueDate ? `, ${late ? "que venció" : "con vencimiento"} el ${dmy(row.dueDate)}` : "";
    const pay = tax === "IVA" ? "el VEP" : "el VEP o la boleta";
    const intro = kind === "VEP" ? `Te enviamos ${pay} para pagar ${what}: ${money(row.pending)}${when}.`
        : `Te recordamos que todavía no recibimos el comprobante de pago de ${what}: ${money(row.pending)}${when}.${due.vep ? ` Adjuntamos ${pay}.` : " Si necesitás el VEP, pedínoslo respondiendo este mensaje."}`;
    const message = `Hola ${personName(row.clientName.trim())}:\n\n${intro}\n\n${kind === "VEP" ? "Cuando lo pagues" : "Si ya lo pagaste"}, respondé este mensaje con el comprobante adjunto o subilo desde acá:\n${receiptMark(due.id)}\n\nDero Company`;
    const subject = `${kind === "VEP" ? "Para pagar" : "Recordatorio de pago"}: ${what} — Dero Company`;
    const content = Buffer.from(due.vep ?? []);
    return { subject, message, content, fileName: due.vep ? `VEP-${tax}-${row.period.slice(3)}${row.period.slice(0, 2)}.pdf` : "", digest: sha(Buffer.from(JSON.stringify([subject, message, sha(content)]))) };
}

async function createNotice(tx: Prisma.TransactionClient, scope: DueScope, profileId: string, tax: DispatchTax, kind: DueNotice, draft: Awaited<ReturnType<typeof draftNotice>>) {
    const { subject, message, content, fileName } = draft, sha256 = sha(content);
    await tx.clientDispatch.create({ data: { ...scope, tax, kind, subject, message, content, fileName, sha256, createdById: profileId } });
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: profileId, action: "client.dispatch.create", targetType: "Period", targetId: scope.periodId, metadata: { periodId: scope.periodId, clientId: scope.clientId, tax, kind, sha256 } });
}
const isDuplicate = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

export async function sendNotice(scope: DueScope, profileId: string, tax: DispatchTax, kind: DueNotice, digest: string) {
    if (!dispatchEnabled(scope.organizationId)) throw new ConflictError("El envío con Dero Gestión no está configurado para este estudio.");
    const draft = await draftNotice(scope, profileId, tax, kind);
    if (draft.digest !== digest) throw new ConflictError("Los datos cambiaron desde que viste el mensaje. Volvé a revisarlo.");
    try {
        await prisma.$transaction((tx) => createNotice(tx, scope, profileId, tax, kind, draft));
    } catch (error) {
        if (isDuplicate(error)) throw new ConflictError("Ya hay un aviso igual en curso.");
        throw error;
    }
}

/**
 * Recordatorio automático: uno por declaración, de 9 a 19 h, desde 3 días antes del vencimiento y hasta ese día. No sale si el
 * pago está registrado, si el cliente ya subió un comprobante sin revisar o si recibió un aviso en las últimas 24 h.
 * Lo dispara la consulta de Dero Gestión, que es quien lo envía.
 */
export async function queueDueReminders(organizationId: string, now = new Date()): Promise<number> {
    const hour = Number(now.toLocaleString("en-US", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", hourCycle: "h23" }));
    if (!dispatchEnabled(organizationId) || hour < 9 || hour >= 19) return 0;
    const from = new Date(today(now)), to = new Date(from.getTime() + AUTO_DAYS * 86_400_000);
    const dues = await prisma.taxDue.findMany({
        where: { organizationId, settledAt: null, remindedAt: null, dueDate: { gte: from, lte: to }, period: { is: { status: "CLOSED" } } },
        select: { id: true, periodId: true, clientId: true, tax: true, createdById: true },
    });
    let queued = 0;
    for (const { id, tax: raw, createdById, ...ids } of dues) {
        const scope = { organizationId, ...ids }, tax = raw as DispatchTax;
        const row = await pendingDue(scope, tax).catch((error) => { if (error instanceof ConflictError) return null; throw error; });
        if (!row || row.uploads.length || (row.last && now.getTime() - Date.parse(row.last.date) < 86_400_000)) continue;
        const draft = await draftNotice(scope, createdById, tax, "REMINDER");
        try {
            await prisma.$transaction(async (tx) => {
                if (!(await tx.taxDue.updateMany({ where: { id, remindedAt: null }, data: { remindedAt: now } })).count) return;
                await createNotice(tx, scope, createdById, tax, "REMINDER", draft);
                queued++;
            });
        } catch (error) {
            if (!isDuplicate(error)) throw error;
        }
    }
    return queued;
}

// ---- Enlace del cliente (sin usuario: vale el token firmado) ----

async function dueForClient(id: string) {
    const due = await prisma.taxDue.findUnique({ where: { id }, select: { id: true, organizationId: true, periodId: true, clientId: true, tax: true, createdAt: true } });
    if (!due || Date.now() - due.createdAt.getTime() > 365 * 86_400_000) throw new NotFoundError();
    return { due, row: await pendingDue(due, due.tax as DispatchTax).catch((error) => { if (error instanceof ConflictError) return null; throw error; }) };
}

/** Sólo impuesto y período: el enlace no muestra datos del cliente ni importes. */
export async function receiptRequest(id: string) {
    const { due, row } = await dueForClient(id);
    const period = await prisma.period.findUniqueOrThrow({ where: { id: due.periodId }, select: { month: true, year: true } });
    return { tax: NAME[due.tax as DispatchTax], period: `${String(period.month).padStart(2, "0")}/${period.year}`, open: row !== null };
}

/** PDF tal como llegó, o una foto JPG pasada a PDF para que siga el mismo camino que «Registrar pago con PDF». */
async function asPdf(data: Uint8Array): Promise<Uint8Array> {
    if (data.length <= MAX_RECEIPT) try {
        if (new TextDecoder("latin1").decode(data.slice(0, 5)) === "%PDF-") {
            const pages = (await PDFDocument.load(data, { ignoreEncryption: true })).getPageCount();
            if (pages >= 1 && pages <= 20) return data;
        } else if (data[0] === 0xff && data[1] === 0xd8) {
            const doc = await PDFDocument.create(), image = await doc.embedJpg(data);
            // Fecha fija: la misma foto da el mismo archivo y no se guarda dos veces.
            doc.setCreationDate(new Date(0)); doc.setModificationDate(new Date(0));
            doc.addPage([image.width, image.height]).drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
            const pdf = await doc.save();
            if (pdf.length <= MAX_RECEIPT) return pdf;
        }
    } catch { /* No es un archivo legible. */ }
    throw new ValidationError("Elegí un PDF o una foto, de hasta 3 MB.", "file");
}

export async function receiveReceipt(id: string, data: Uint8Array) {
    const { due, row } = await dueForClient(id);
    if (!row) throw new ConflictError("Este pago ya está registrado. ¡Gracias!");
    if (row.uploads.length >= 5) throw new ConflictError("Ya recibimos varios archivos de este pago. Los estamos revisando.");
    const content = await asPdf(data);
    await prisma.taxReceiptUpload.upsert({ where: { dueId_sha256: { dueId: due.id, sha256: sha(content) } }, create: { dueId: due.id, content: Buffer.from(content), sha256: sha(content) }, update: { discardedAt: null } });
}

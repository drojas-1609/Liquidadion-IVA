import "server-only";
import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import prisma from "../prisma";
import { recordAudit } from "../auth/audit";
import { ConflictError, NotFoundError, ValidationError } from "../auth/errors";
import { arcaQuotaRules, postgresQuotaStore } from "../arca-padron/quota-store";
import { LookupFailure } from "../arca-padron/http";
import { productionLookupEnabled } from "../arca-padron/production-switch";
import { defaultLookupDeps, issueTicket } from "../arca-padron/service";
import { postgresTicketStore, TicketStoreFailure, TicketUnavailable } from "../arca-padron/ticket-store";
import { XmlParseError } from "../arca-padron/xml";
import { newPeriod, destination } from "../dero-period";
import { assertNoSalesRangeOverlapUnderLock } from "../invoice-range";
import { VAT_CONDITION_CLIENTE_EXTERIOR } from "../arca/catalogs";
import { ZERO } from "../decimal";
import { lockPeriodForWrite } from "../period-lock";
import { authorize, consultOther, foreignTables, RejectedError, reserve, UncertainError, type ForeignTables, type ArcaMessage, type Authorization, type EmitDeps, type OriginalCheck } from "./emit";
import { certificateCuit } from "./issuer-check";
import { billingActivities, checkClassification, type ClientScope } from "./products";
import type { OriginalView } from "./preview-types";
import { SALE_CONDITIONS } from "./product-types";
import type { BillingService } from "./services";
import { salesRecord, type LineClass } from "./register";
import type { IssuerPrint } from "./voucher-pdf";
import { argentinaDay, buildVoucher, VoucherError, type Currency, type LineVat, type Voucher, type VoucherInput, type VoucherKind } from "./voucher";

/**
 * Emisión real. Orden, para que nunca haya dos comprobantes por el mismo pedido ni uno autorizado que se pierda:
 *   1. control de permisos, período abierto y clasificación, sin tocar ARCA;
 *   2. ARCA dice el próximo número y se guarda el pedido (RESERVED) con ese número;
 *   3. se pide el CAE; si la respuesta se pierde, el pedido queda RESERVED y sólo se puede reintentar con ese número;
 *   4. se guarda el CAE; 5. se registra la venta en el período. Si falla el paso 5, el CAE ya está a salvo y se reintenta.
 */
export interface IssueInput {
    /** UUID que genera la pantalla: repetir el pedido devuelve el mismo comprobante. */
    id: string;
    kind: VoucherKind;
    date: string;
    service?: { from: string; to: string };
    due?: string;
    receiver: { condition: number; docType: number; doc: string; name: string; address: string; country?: number; taxId?: string };
    /** Factura de crédito MiPyME. */
    fce?: { cbu: string; transfer: "SCA" | "ADC"; deliveryNotes?: string };
    /** Nota sobre una MiPyME: anula un comprobante que el cliente rechazó. */
    annuls?: boolean;
    currency: Currency;
    paidInCurrency: boolean;
    payment: string;
    lines: { productId: string; description: string; quantity: string; price: string }[];
    /** Nota: comprobante emitido desde la app que corrige. */
    associatedId?: string;
    /** Nota: comprobante emitido con otro sistema. */
    associated?: OriginalRef & { date: string };
}
export interface OriginalRef { code: number; point: number; number: number }
export interface IssueDeps { representative: string; emit: EmitDeps }
interface Stored { input: VoucherInput; classes: LineClass[]; print: IssuerPrint; environment: EmitDeps["environment"] }
type Row = Prisma.IssuedVoucherGetPayload<object>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const day = (d: Date) => d.toISOString().slice(0, 10);
const utc = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const LETTER_CONCEPT = { PRODUCT: 1, SERVICE: 2 } as const;

/** Facturas y notas A, B y C, comunes y MiPyME. */
const ORIGINAL_CODES = [1, 2, 3, 6, 7, 8, 11, 12, 13].flatMap((c) => [c, c + 200]);
export function parseOriginalRef(value: unknown): OriginalRef {
    const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>, [code, point, number] = [v.code, v.point, v.number].map(Number);
    if (!ORIGINAL_CODES.includes(code) || !Number.isInteger(point) || point < 1 || point > 99998 || !Number.isInteger(number) || number < 1 || number > 99_999_999) throw new ValidationError("Revisá el tipo, el punto de venta y el número del comprobante que corrige la nota.", "associated");
    return { code, point, number };
}

/** Forma del pedido. Los importes, las fechas y las reglas de ARCA las controla `buildVoucher`. */
export function parseIssueInput(body: unknown): IssueInput {
    const o = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {}), b = o(body), r = o(b.receiver), s = o(b.service), f = o(b.fce);
    const str = (v: unknown, max = 300) => (typeof v === "string" && v.length <= max ? v : "");
    if (typeof b.id !== "string" || !UUID.test(b.id)) throw new ValidationError("Recargá la página y probá de nuevo.", "id");
    if (b.kind !== "FACTURA" && b.kind !== "DEBITO" && b.kind !== "CREDITO") throw new ValidationError("Elegí el tipo de comprobante.", "kind");
    if (!(SALE_CONDITIONS as readonly unknown[]).includes(b.payment)) throw new ValidationError("Elegí la condición de venta.", "payment");
    if (!Array.isArray(b.lines)) throw new ValidationError("Cargá al menos un renglón.", "lines");
    return {
        id: b.id, kind: b.kind, date: str(b.date), ...(b.service ? { service: { from: str(s.from), to: str(s.to) } } : {}), ...(b.due ? { due: str(b.due) } : {}),
        receiver: { condition: Number(r.condition), docType: Number(r.docType), doc: str(r.doc, 20), name: str(r.name), address: str(r.address), ...(r.country ? { country: Number(r.country), taxId: str(r.taxId, 50) } : {}) },
        ...(b.fce ? { fce: { cbu: str(f.cbu, 40).replace(/[\s-]/g, ""), transfer: str(f.transfer, 3) as "SCA", ...(f.deliveryNotes ? { deliveryNotes: str(f.deliveryNotes).trim() } : {}) } } : {}), ...(typeof b.annuls === "boolean" ? { annuls: b.annuls } : {}),
        currency: str(b.currency) as Currency, paidInCurrency: b.paidInCurrency === true, payment: str(b.payment),
        lines: b.lines.map(o).map((l) => ({ productId: str(l.productId, 40), description: str(l.description, 1000), quantity: str(l.quantity, 30), price: str(l.price, 30) })),
        ...(b.associatedId ? { associatedId: str(b.associatedId, 40) } : b.associated ? { associated: { ...parseOriginalRef(b.associated), date: str(o(b.associated).date) } } : {}),
    };
}

/** Conexión real: sólo en producción, con el certificado del estudio y los mismos frenos que el resto de las consultas. */
export async function issueDeps(organizationId: string, profileId: string): Promise<IssueDeps> {
    const deps = defaultLookupDeps(), { config } = deps, representative = certificateCuit();
    if (!deps.production || !representative || !config.configured || config.environment !== "produccion" || !config.ticketScope || !config.cacheKeys || !(await productionLookupEnabled(organizationId)))
        throw new ConflictError("La conexión con ARCA no está habilitada acá. Sólo se emite en producción.");
    const quota = await postgresQuotaStore().consume(arcaQuotaRules({ profileId, organizationId, certificateKey: deps.production.certificateKey }, deps.production.quotas));
    if (!quota.ok) throw new ConflictError("Se alcanzó el límite de consultas a ARCA del estudio. Probá de nuevo en unos minutos.");
    const { ticketScope, cacheKeys } = config;
    return {
        representative,
        emit: {
            environment: config.environment, fetchImpl: deps.fetchImpl, timeoutMs: 6_000, nowMs: deps.nowMs,
            ticket: (service) => postgresTicketStore(createHash("sha256").update(`${ticketScope}|${service}`).digest("hex"), cacheKeys).getOrIssue(() => issueTicket(deps, config, service)),
        },
    };
}

async function issuerRow(scope: ClientScope, representative: string, db: PrismaClient, service: BillingService) {
    const client = await db.client.findFirst({ where: { id: scope.clientId, organizationId: scope.organizationId }, select: { cuit: true, condition: true } });
    if (!client) throw new NotFoundError();
    const cuit = client.cuit.replace(/\D/g, "");
    const issuer = await db.billingIssuer.findFirst({ where: { ...scope, service, enabled: true, status: "OK", targetCuit: cuit, representativeCuit: representative } });
    if (!issuer?.point || !issuer.print) throw new ConflictError(service === "WSFE" ? "La emisión no está activada para este cliente." : "Las facturas de exportación no están activadas para este cliente.");
    // El logo no se copia en cada comprobante.
    return { cuit, condition: client.condition, point: issuer.point, print: { ...(issuer.print as unknown as IssuerPrint), logo: undefined } };
}

/** El comprobante que corrige una nota: emitido desde la app o, si no, el que figura en las ventas. */
async function localOriginal(scope: ClientScope, issuerCuit: string, { code, point, number }: OriginalRef, db: PrismaClient) {
    const row = await db.issuedVoucher.findFirst({ where: { ...scope, issuerCuit, service: "WSFE", status: "AUTHORIZED", code, point, number } });
    const sale = row ? null : await db.invoice.findFirst({
        where: { ...scope, category: "SALES", voucherCode: code, pointOfSale: point, number, voucherDate: { not: null }, voucherTotalAmount: { not: null } },
        select: { voucherDate: true, voucherTotalAmount: true, counterpartyDocType: true, counterpartyDocNumber: true, counterpartyName: true, counterpartyVatConditionCode: true },
    });
    return { row, sale: sale && { date: day(sale.voucherDate!), total: sale.voucherTotalAmount!, docType: sale.counterpartyDocType ?? 0, doc: (sale.counterpartyDocNumber ?? "").replace(/\D/g, "") || "0", name: sale.counterpartyName ?? "", condition: sale.counterpartyVatConditionCode } };
}

/** Países y tipos de cliente del exterior, tal como los tiene ARCA hoy. */
export async function exportTables(scope: ClientScope, deps: IssueDeps, db: PrismaClient = prisma): Promise<ForeignTables> {
    const { cuit } = await issuerRow(scope, deps.representative, db, "WSFEX");
    try { return await foreignTables(deps.emit, cuit); }
    catch (e) { if (arcaTrouble(e) || e instanceof RejectedError) throw new ConflictError("No se pudo traer la lista de países de ARCA. Probá de nuevo en unos minutos."); throw e; }
}

/** El último CBU que se usó en una factura MiPyME, para no volver a escribirlo. */
export async function lastCbu(scope: ClientScope, db: Pick<PrismaClient, "issuedVoucher"> = prisma): Promise<string> {
    const row = await db.issuedVoucher.findFirst({ where: { ...scope, status: "AUTHORIZED", code: { in: [201, 206, 211] } }, orderBy: { createdAt: "desc" }, select: { data: true } });
    const fce = (row?.data as unknown as Stored | undefined)?.input.fce;
    return fce && "cbu" in fce ? fce.cbu : "";
}

/** Busca el comprobante que corrige la nota en la app y en ARCA. */
export async function findOriginal(scope: ClientScope, ref: OriginalRef, deps: IssueDeps, db: PrismaClient = prisma): Promise<OriginalView> {
    const { cuit } = await issuerRow(scope, deps.representative, db, "WSFE"), { row, sale } = await localOriginal(scope, cuit, ref, db);
    if (row) {
        const { input } = row.data as unknown as Stored, { docType, doc, name, condition } = input.receiver;
        return { associatedId: row.id, date: day(row.date), currency: input.currency, total: totalOf(row.data as unknown as Stored, row).toFixed(2), receiver: { docType, doc, name, condition }, inArca: true };
    }
    let found;
    try { found = await consultOther(deps.emit, "WSFE", cuit, ref.code, ref.point, ref.number); }
    catch (e) { if (arcaTrouble(e)) throw new ConflictError("No se pudo consultar a ARCA. Probá de nuevo en unos minutos."); throw e; }
    if (!found) {
        if (!sale) throw new ConflictError("No encontramos ese comprobante en ARCA ni en las ventas del cliente. Revisá el número o importá las ventas de ese mes y buscalo de nuevo.");
        return { associatedId: null, date: sale.date, currency: "PES", total: sale.total.toFixed(2), receiver: { docType: sale.docType, doc: sale.doc, name: sale.name, condition: sale.condition }, inArca: false };
    }
    const [docType, doc] = found.receiver.split("|"), date = found.date.replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3");
    if (sale && (sale.date !== date || sale.docType !== Number(docType) || sale.doc !== doc)) throw new ConflictError("Ese comprobante figura en las ventas con otra fecha u otro cliente que en ARCA. Corregí la venta antes de hacer la nota.");
    if (found.currency !== "PES" && found.currency !== "DOL" && found.currency !== "060") throw new ConflictError("Ese comprobante está en una moneda que la app no emite.");
    return { associatedId: null, date, currency: found.currency, total: Number(found.total).toFixed(2), receiver: { docType: Number(docType), doc, name: sale?.name ?? "", condition: sale?.condition ?? null }, inArca: true };
}

/**
 * Arma el comprobante con los datos de la base y controla todo lo que se puede saber sin preguntarle a ARCA.
 * `anyMonth`: el cliente factura lo del mes en los primeros días del siguiente, aunque el estudio ya lo haya cerrado (decisión del estudio, 24/12/2026).
 * Se emite igual y la venta espera a que el estudio la registre.
 */
export async function prepareIssue(scope: ClientScope, input: IssueInput, representative: string, nowMs: number, db: PrismaClient = prisma, anyMonth = false) {
    const own = input.kind !== "FACTURA" && input.associatedId ? await db.issuedVoucher.findFirst({ where: { ...scope, id: input.associatedId, status: "AUTHORIZED" } }) : null;
    const issuer = await issuerRow(scope, representative, db, own ? own.service as BillingService : input.receiver.condition === VAT_CONDITION_CLIENTE_EXTERIOR ? "WSFEX" : "WSFE");
    const products = await db.billingProduct.findMany({ where: { ...scope, active: true, id: { in: input.lines.map((l) => l.productId) } } });
    const rows = input.lines.map((l) => {
        const product = products.find((p) => p.id === l.productId);
        if (!product) throw new ValidationError("Elegí un producto o servicio en cada renglón.", "lines");
        return { product, line: l };
    });
    for (const product of new Set(rows.map((r) => r.product))) await checkClassification(scope, { vat: product.vat as never, activityCode: product.activityCode, iibbActivityCode: product.iibbActivityCode }, db);
    const concept = rows.reduce<number>((c, r) => c | LETTER_CONCEPT[r.product.kind as "PRODUCT" | "SERVICE"], 0) as 1 | 2 | 3;

    let original: { row: Row; stored: Stored } | null = null, sale: Awaited<ReturnType<typeof localOriginal>>["sale"] = null;
    if (input.kind !== "FACTURA") {
        const external = !input.associatedId && input.associated ? await localOriginal(scope, issuer.cuit, input.associated, db) : null;
        const row = external ? external.row : own?.issuerCuit === issuer.cuit ? own : null;
        if (row) original = { row, stored: row.data as unknown as Stored };
        else if (external) sale = external.sale;
        else throw new ValidationError("Elegí el comprobante que corrige la nota.", "associatedId");
    }
    const today = argentinaDay(nowMs);
    // Con otro sistema, lo que dicen las ventas manda sobre lo que mandó la pantalla; si no está cargada, lo controla ARCA al emitir.
    const associated = original ? { code: original.row.code, point: original.row.point, number: original.row.number, date: day(original.row.date) } : input.kind !== "FACTURA" && input.associated ? { ...input.associated, date: sale?.date ?? input.associated.date } : null;
    const receiver = original?.stored.input.receiver ?? (sale ? { ...input.receiver, docType: sale.docType, doc: sale.doc } : input.receiver);
    // Una nota sobre una MiPyME también es MiPyME.
    if (associated && associated.code > 200 && input.annuls === undefined) throw new ValidationError("Indicá si el cliente rechazó el comprobante.", "annuls");
    const fce = associated ? (associated.code > 200 ? { annuls: input.annuls === true } : undefined) : input.fce;
    const data: VoucherInput = {
        issuer: { cuit: issuer.cuit, condition: issuer.condition }, kind: input.kind, point: issuer.point, date: input.date, concept,
        ...(concept !== 1 ? { service: input.service } : {}), ...(concept !== 1 || input.fce ? { due: input.due } : {}), ...(fce ? { fce } : {}),
        // La nota va al mismo cliente y en la misma moneda que el comprobante que corrige.
        receiver, currency: original?.stored.input.currency ?? input.currency,
        ...(input.kind === "FACTURA" && input.currency !== "PES" ? { paidInCurrency: input.paidInCurrency } : {}), payment: input.payment,
        lines: rows.map(({ product, line }) => ({ description: line.description.trim() || product.name, quantity: line.quantity, price: line.price, ...(product.vat && receiver.condition !== VAT_CONDITION_CLIENTE_EXTERIOR ? { vat: product.vat as LineVat } : {}) })),
        ...(associated ? { associated } : {}),
    };
    let voucher: Voucher;
    try { voucher = buildVoucher(data, today); } catch (e) { if (e instanceof VoucherError) throw new ValidationError(e.message); throw e; }
    const classes: LineClass[] = rows.map(({ product: p }) => ({ kind: p.kind as LineClass["kind"], activityCode: p.activityCode, iibbActivityCode: p.iibbActivityCode }));

    let credited = ZERO;
    if (associated && input.kind === "CREDITO") {
        // Lo ya acreditado cuenta: entre todas, las notas de crédito no pueden superar lo facturado y debitado.
        const notes = await db.issuedVoucher.findMany({ where: { ...scope, status: { not: "REJECTED" }, data: { path: ["input", "associated", "number"], equals: associated.number } }, select: { data: true } });
        for (const n of notes) {
            const { input: note } = n.data as unknown as Stored;
            if (note.associated?.code !== associated.code || note.associated.point !== associated.point) continue;
            const t = buildVoucher(note, note.date).totals.total;
            credited = note.kind === "CREDITO" ? credited.plus(t) : credited.minus(t);
        }
        // Las ventas están en pesos: en otra moneda lo controla ARCA al emitir.
        const total = original ? totalOf(original.stored, original.row) : data.currency === "PES" ? sale?.total : undefined;
        if (total && voucher.totals.total.plus(credited).greaterThan(total)) throw new ValidationError(`La nota de crédito supera lo que queda del comprobante (${total.minus(credited).toFixed(2)}).`, "lines");
    }
    // ARCA no acepta una fecha anterior a la del último del mismo tipo y punto de venta (10016).
    const later = await db.issuedVoucher.findFirst({ where: { ...scope, issuerCuit: issuer.cuit, service: voucher.ws, code: voucher.code, point: voucher.point, status: "AUTHORIZED", date: { gt: utc(voucher.date) } }, orderBy: { date: "desc" }, select: { date: true } });
    if (later) throw new ValidationError(`Ya emitiste uno de este tipo con fecha ${day(later.date).split("-").reverse().join("/")}. ARCA no permite volver a una fecha anterior.`, "date");
    if (!anyMonth) await openPeriod(scope, voucher.date, db);
    return { voucher, stored: { input: data, classes, print: issuer.print }, check: { inBooks: sale !== null, credited } satisfies OriginalCheck };
}
const totalOf = (s: Stored, row: Row) => buildVoucher(s.input, day(row.date)).totals.total;

/** El mes de la fecha tiene que estar abierto: si no, la factura quedaría fuera de la liquidación. */
async function openPeriod(scope: ClientScope, date: string, db: PrismaClient | Prisma.TransactionClient, issued = false): Promise<string | null> {
    const [year, month] = date.split("-").map(Number), label = `${String(month).padStart(2, "0")}/${year}`;
    const period = await db.period.findFirst({ where: { ...scope, year, month }, select: { id: true, status: true } });
    if (period && period.status !== "OPEN") throw new ConflictError(`El período ${label} está cerrado: reabrilo ${issued ? "para registrar la venta. Si ya presentaste ese mes, corresponde rectificarlo" : "o usá otra fecha"}.`);
    if (period) return period.id;
    const latest = await db.period.findFirst({ where: scope, orderBy: [{ year: "desc" }, { month: "desc" }], select: { year: true, month: true } });
    if (destination({ year, month }, null, latest) !== "create") throw new ConflictError(`El cliente no tiene el período ${label}: crealo ${issued ? "para registrar la venta" : "antes de emitir"}.`);
    return null;
}

/** Resumen de lo que se va a emitir. La confirmación tiene que coincidir: si algo cambió entre medio, no se emite. */
export function confirmation(v: Voucher): string {
    return createHash("sha256").update(JSON.stringify([v.code, v.point, v.date, v.receiver, v.currency, v.service ?? null, v.due ?? null, v.associated ?? null, v.fce ?? null, v.payment, v.paidInCurrency ?? false, v.lines.map((l) => [l.description, l.quantity.toFixed(), l.price.toFixed(), l.vat]), v.totals.total.toFixed(2)])).digest("hex");
}

const arcaTrouble = (e: unknown) => e instanceof LookupFailure || e instanceof XmlParseError || e instanceof TicketStoreFailure || e instanceof TicketUnavailable;
const auditOf = (row: Pick<Row, "service" | "code" | "point" | "number">, status: string) => ({ service: row.service, voucherCode: row.code, pointOfSale: row.point, number: row.number, status });

export async function issueVoucher(scope: ClientScope, profileId: string, input: IssueInput, confirm: string, deps: IssueDeps, db: PrismaClient = prisma, anyMonth = false): Promise<Row> {
    const repeated = await db.issuedVoucher.findUnique({ where: { id: input.id } });
    if (repeated) {
        if (repeated.clientId !== scope.clientId || repeated.organizationId !== scope.organizationId) throw new NotFoundError();
        return repeated;
    }
    const { voucher, stored, check } = await prepareIssue(scope, input, deps.representative, deps.emit.nowMs(), db, anyMonth);
    if (confirmation(voucher) !== confirm) throw new ConflictError("El comprobante cambió desde que lo revisaste. Revisalo de nuevo.");
    const waiting = () => new ConflictError("Hay un comprobante de este tipo esperando respuesta de ARCA. Resolvelo antes de emitir otro.");
    if (await db.issuedVoucher.count({ where: { ...scope, code: voucher.code, point: voucher.point, status: "RESERVED" } })) throw waiting();

    let reservation;
    try { reservation = await reserve(deps.emit, voucher, check); }
    catch (e) {
        if (e instanceof VoucherError) throw new ValidationError(e.message);
        if (e instanceof RejectedError) throw new ConflictError(`ARCA respondió: ${e.message}`);
        if (arcaTrouble(e)) throw new ConflictError("No se pudo consultar a ARCA. No se emitió nada: probá de nuevo en unos minutos.");
        throw e;
    }
    const key = { service: voucher.ws, code: voucher.code, point: voucher.point, number: reservation.number };
    let row: Row;
    try {
        row = await db.$transaction(async (tx) => {
            const created = await tx.issuedVoucher.create({ data: {
                id: input.id, ...scope, ...key, issuerCuit: voucher.issuer.cuit, representativeCuit: deps.representative, requestId: BigInt(reservation.id), date: utc(voucher.date), rate: reservation.rate,
                data: { ...stored, environment: deps.emit.environment } as unknown as Prisma.InputJsonValue, createdById: profileId,
            } });
            await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: profileId, action: "billing.voucher", targetType: "Client", targetId: scope.clientId, metadata: auditOf(key, "RESERVED") });
            return created;
        });
    } catch (e) { if (isUnique(e)) throw waiting(); throw e; }
    return settle(row, profileId, deps, db);
}

/** Pide (o vuelve a pedir, con el mismo número) el CAE y registra la venta. Seguro de repetir. */
export async function settle(row: Row, profileId: string, deps: IssueDeps | null, db: PrismaClient = prisma): Promise<Row> {
    const scope = { organizationId: row.organizationId, clientId: row.clientId }, stored = row.data as unknown as Stored;
    // Con la fecha del pedido, no la de hoy: es el mismo comprobante.
    const voucher = buildVoucher(stored.input, argentinaDay(row.createdAt.getTime()));
    let current = row;
    if (row.status === "RESERVED") {
        if (!deps) throw new Error("emisión: falta la conexión con ARCA");
        if (row.representativeCuit !== deps.representative || stored.environment !== deps.emit.environment) throw new ConflictError("Este comprobante se pidió con otro certificado. Consultalo en ARCA.");
        const finish = (status: "AUTHORIZED" | "REJECTED", data: Prisma.IssuedVoucherUpdateManyMutationInput) => db.$transaction(async (tx) => {
            const { count } = await tx.issuedVoucher.updateMany({ where: { id: row.id, status: "RESERVED" }, data: { status, ...data } });
            if (count) await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: profileId, action: "billing.voucher", targetType: "Client", targetId: scope.clientId, metadata: auditOf(row, status) });
            return tx.issuedVoucher.findUniqueOrThrow({ where: { id: row.id } });
        });
        try {
            const auth = await authorize(deps.emit, voucher, { number: row.number, id: Number(row.requestId), rate: row.rate });
            current = await finish("AUTHORIZED", { cae: auth.cae, caeDue: utc(auth.caeDue.replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3")), rate: auth.rate });
        } catch (e) {
            if (e instanceof RejectedError) return finish("REJECTED", { messages: e.messages as unknown as Prisma.InputJsonValue });
            // Sin respuesta: queda en espera, con su número.
            if (e instanceof UncertainError || arcaTrouble(e)) return row;
            throw e;
        }
    }
    if (current.status !== "AUTHORIZED" || current.invoiceId) return current;
    try { return await registerSale(current, voucher, stored.classes, profileId, db); }
    // El CAE ya está guardado: la pantalla muestra que falta registrar la venta.
    catch (e) {
        if (row.status === "AUTHORIZED") throw e;
        console.error("[billing] register", e instanceof Error ? e.name : "error");
        return current;
    }
}

async function registerSale(row: Row, voucher: Voucher, classes: LineClass[], profileId: string, db: PrismaClient): Promise<Row> {
    const { organizationId, clientId } = row, scope = { organizationId, clientId };
    return db.$transaction(async (tx) => {
        const [year, month] = voucher.date.split("-").map(Number);
        const periodId = await openPeriod(scope, voucher.date, tx, true) ?? await newPeriod(tx, { ...scope, actorProfileId: profileId }, { year, month });
        await lockPeriodForWrite(tx, periodId, organizationId);
        const { invoice, vatLines, items } = salesRecord(voucher, { number: row.number, rate: row.rate }, classes, { ...scope, periodId });
        const lines = items.map(({ organizationId: own, ...i }) => { void own; return i; });
        // Si el importador llegó antes, se completa esa misma venta en lugar de duplicarla.
        const found = await tx.invoice.findFirst({ where: { ...scope, category: "SALES", voucherCode: row.code, pointOfSale: row.point, number: row.number }, select: { id: true, voucherTotalAmount: true, taxedNetAmount: true, totalVatAmount: true } });
        let invoiceId: string;
        if (found) {
            if (!found.voucherTotalAmount?.equals(invoice.voucherTotalAmount) || !found.taxedNetAmount?.equals(invoice.taxedNetAmount) || !found.totalVatAmount?.equals(invoice.totalVatAmount)) throw new ConflictError("La venta ya estaba cargada con otros importes.");
            await tx.invoice.update({ where: { id: found.id }, data: { activityCode: invoice.activityCode, saleOperationType: invoice.saleOperationType, buyerType: invoice.buyerType, counterpartyVatConditionCode: invoice.counterpartyVatConditionCode, updatedById: profileId, items: { create: lines } } });
            invoiceId = found.id;
        } else {
            await assertNoSalesRangeOverlapUnderLock(tx, { ...scope, voucherCode: row.code, pointOfSale: row.point, from: row.number, to: row.number });
            const created = await tx.invoice.create({ data: { ...invoice, workNote: `Emitida desde la app · CAE ${row.cae}`, createdById: profileId, updatedById: profileId, vatLines: { create: vatLines }, items: { create: lines } } });
            await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "invoice.create", targetType: "Invoice", targetId: created.id, metadata: { periodId, category: "SALES", voucherCode: row.code } });
            invoiceId = created.id;
        }
        return tx.issuedVoucher.update({ where: { id: row.id }, data: { invoiceId } });
    }, { maxWait: 5000, timeout: 8000 });
}

/** Cambia la actividad de un renglón ya registrado (mes abierto). No modifica el comprobante: sólo cómo se liquida. */
export async function reclassifyItem(scope: ClientScope, profileId: string, voucherId: string, position: number, change: { activityCode: string | null; iibbActivityCode: string | null }, db: PrismaClient = prisma): Promise<void> {
    await db.$transaction(async (tx) => {
        const row = await tx.issuedVoucher.findFirst({ where: { ...scope, id: voucherId }, select: { invoiceId: true } });
        const sale = row?.invoiceId ? await tx.invoice.findFirst({ where: { id: row.invoiceId, organizationId: scope.organizationId }, select: { id: true, periodId: true } }) : null;
        if (!sale) throw new NotFoundError();
        await lockPeriodForWrite(tx, sale.periodId, scope.organizationId);
        const item = await tx.invoiceItem.findFirst({ where: { invoiceId: sale.id, position }, select: { id: true } });
        if (!item) throw new NotFoundError();
        const { arca, iibb } = await billingActivities(scope, tx);
        if (change.activityCode === null ? arca.length > 0 : !arca.some((a) => a.code === change.activityCode)) throw new ValidationError("Elegí la actividad para IVA.", "activityCode");
        if (change.iibbActivityCode === null ? iibb.length > 0 : !iibb.some((a) => a.code === change.iibbActivityCode)) throw new ValidationError("Elegí la actividad para Ingresos Brutos.", "iibbActivityCode");
        await tx.invoiceItem.update({ where: { id: item.id }, data: change });
        await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: profileId, action: "invoice.classification_change", targetType: "Period", targetId: sale.periodId, metadata: { periodId: sale.periodId, category: "SALES", count: 1, changedFields: "item" } });
    });
}

export interface IssuedView {
    id: string; status: "RESERVED" | "AUTHORIZED" | "REJECTED"; letter: string; kind: VoucherKind; code: number; label: string; date: string; receiver: string; currency: Currency; total: string; registered: boolean; messages: ArcaMessage[];
    /** Último envío por mail. */
    email: { to: string; status: "SENDING" | "SENT" | "FAILED"; at: string } | null;
    items: { description: string; position: number; activityCode: string | null; iibbActivityCode: string | null }[];
    /** Para armar una nota. */
    lines: { description: string; quantity: string; price: string }[];
}
/** Los que falta resolver (sin respuesta de ARCA o sin registrar en ventas) y, si se pide, uno puntual. Los demás se ven en Ventas. */
export async function issuedViews(scope: ClientScope, id: string | null = null, db: Pick<PrismaClient, "issuedVoucher"> = prisma): Promise<IssuedView[]> {
    const rows = await db.issuedVoucher.findMany({ where: { ...scope, OR: [{ status: "RESERVED" }, { status: "AUTHORIZED", invoiceId: null }, ...(id ? [{ id }] : [])] }, orderBy: [{ createdAt: "desc" }], take: 100, include: { emails: { orderBy: { createdAt: "desc" }, take: 1 }, invoice: { select: { items: { select: { position: true, description: true, activityCode: true, iibbActivityCode: true }, orderBy: { position: "asc" } } } } } });
    return rows.map(issuedView);
}
type ViewRow = Row & { emails?: { recipient: string; status: string; createdAt: Date }[]; invoice?: { items: IssuedView["items"] } | null };
function issuedView(r: ViewRow): IssuedView {
    const { input } = r.data as unknown as Stored, v = buildVoucher(input, day(r.date)), email = r.emails?.[0];
    return {
        id: r.id, status: r.status as IssuedView["status"], letter: v.letter, kind: v.kind, code: r.code, label: `${String(r.point).padStart(5, "0")}-${String(r.number).padStart(8, "0")}`, date: day(r.date), receiver: v.receiver.name,
        currency: v.currency, total: v.totals.total.toFixed(2), registered: r.invoiceId !== null, messages: r.messages as unknown as ArcaMessage[], items: r.invoice?.items ?? [],
        email: email ? { to: email.recipient, status: email.status as "SENT", at: email.createdAt.toISOString() } : null,
        lines: input.lines.map((l) => ({ description: l.description, quantity: l.quantity, price: l.price })),
    };
}
/** Lo que ve el cliente en su acceso: los últimos que se emitieron desde la app. shortcut: sin paginar, agregarlo si alguno pasa los 200. */
export async function portalVouchers(scope: ClientScope, db: Pick<PrismaClient, "issuedVoucher"> = prisma): Promise<IssuedView[]> {
    return (await db.issuedVoucher.findMany({ where: scope, orderBy: { createdAt: "desc" }, take: 200 })).map(issuedView);
}
/** Autorizados por ARCA que todavía no están en ventas, por cliente. */
export async function unregisteredVouchers(client: Prisma.ClientWhereInput, db: Pick<PrismaClient, "issuedVoucher"> = prisma) {
    const rows = await db.issuedVoucher.findMany({ where: { client, status: "AUTHORIZED", invoiceId: null }, select: { client: { select: { id: true, name: true } } }, orderBy: { createdAt: "asc" } });
    const byClient = new Map<string, { id: string; name: string; count: number }>();
    for (const { client: c } of rows) byClient.set(c.id, { ...c, count: (byClient.get(c.id)?.count ?? 0) + 1 });
    return [...byClient.values()];
}

/** Todo lo que hace falta para volver a imprimir el mismo PDF. */
export async function issuedForPdf(scope: ClientScope, id: string, db: Pick<PrismaClient, "issuedVoucher" | "billingIssuer"> = prisma): Promise<{ voucher: Voucher; auth: Authorization; print: IssuerPrint; environment: Stored["environment"] }> {
    const r = UUID.test(id) ? await db.issuedVoucher.findFirst({ where: { ...scope, id, status: "AUTHORIZED" } }) : null;
    if (!r?.cae || !r.caeDue) throw new NotFoundError();
    const stored = r.data as unknown as Stored, issuer = await db.billingIssuer.findFirst({ where: { ...scope, service: r.service, targetCuit: r.issuerCuit }, select: { print: true } });
    return { voucher: buildVoucher(stored.input, day(r.date)), auth: { number: r.number, cae: r.cae, caeDue: day(r.caeDue).replaceAll("-", ""), rate: r.rate, recovered: false }, print: { ...stored.print, logo: (issuer?.print as IssuerPrint | null)?.logo }, environment: stored.environment };
}

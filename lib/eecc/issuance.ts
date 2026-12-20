import { createHash } from "node:crypto";

/**
 * EECC E5d: checklist de pre-cierre (especificación v1.2, §6) y estados del
 * documento (§12, principio P7): BORRADOR → REVISADO → APROBADO → EMITIDO.
 *
 * Lógica pura: recibe lo ya leído de la base y devuelve qué falta en cada paso.
 * Lo que decide el Contador (marcar un ítem, revisar, emitir) se guarda aparte;
 * acá sólo se calcula si alcanza.
 */

export const PRE_CLOSE_STATES = ["DONE", "NOT_DONE", "NA"] as const;
export type PreCloseState = (typeof PRE_CLOSE_STATES)[number];

/** ALWAYS: bloquea siempre (salvo «No aplica» justificado). IF_APPLIES: bloquea si corresponde. */
export interface PreCloseDef { code: string; label: string; blocks: "ALWAYS" | "IF_APPLIES"; when?: string }

export const PRE_CLOSE_ITEMS: readonly PreCloseDef[] = [
    { code: "C1", label: "Cuentas de bancos y billeteras conciliadas con el extracto al cierre (diferencia $0,00)", blocks: "ALWAYS" },
    { code: "C2", label: "Arqueo de caja al cierre (o retrotraído) cargado", blocks: "ALWAYS" },
    { code: "C3", label: "Inventario valuado al cierre cargado", blocks: "IF_APPLIES", when: "si hay bienes de cambio" },
    { code: "C4", label: "Amortizaciones del ejercicio calculadas", blocks: "ALWAYS" },
    { code: "C5", label: "Liquidaciones de IVA e IIBB de los 12 meses, conciliadas con los libros", blocks: "ALWAYS" },
    { code: "C6", label: "F.931 de los 12 meses, conciliado con la nómina y las deudas", blocks: "ALWAYS" },
    { code: "C7", label: "Provisión de Ganancias calculada (o quebranto documentado)", blocks: "ALWAYS" },
    { code: "C8", label: "Cotizaciones de inversiones al cierre cargadas", blocks: "IF_APPLIES", when: "si hay inversiones" },
    { code: "C9", label: "«Cobros a identificar» = 0", blocks: "ALWAYS" },
    { code: "C10", label: "Sin comprobantes duplicados", blocks: "ALWAYS" },
    { code: "C11", label: "Aportes y préstamos de socios con evidencia, acuerdo y acta adjuntos", blocks: "IF_APPLIES", when: "si existen" },
    { code: "C12", label: "Índices FACPCE cargados hasta el mes de cierre", blocks: "ALWAYS" },
    { code: "C13", label: "EECC del ejercicio anterior emitidos (para los comparativos)", blocks: "ALWAYS", when: "salvo el primer ejercicio" },
    { code: "C14", label: "Acta de aprobación de los EECC anteriores (reserva legal)", blocks: "IF_APPLIES", when: "si corresponde" },
    { code: "C15", label: "Hechos posteriores cargados por el Contador (o «no existen»)", blocks: "ALWAYS" },
];
export const PRE_CLOSE_CODES = PRE_CLOSE_ITEMS.map((i) => i.code);

export interface SavedPreCloseItem { code: string; state: PreCloseState; justification: string | null; updatedAt: string }
/** Propuesta del sistema para un ítem, con el porqué (se muestra en la pantalla). */
export interface PreCloseProposal { state: PreCloseState; reason: string }

export interface PreCloseRow extends PreCloseDef {
    state: PreCloseState | null;
    source: "MANUAL" | "AUTO" | null;
    justification: string | null;
    proposal: PreCloseProposal | null;
    /** true = todavía bloquea la revisión. */
    pending: boolean;
}

export interface PreCloseResult { rows: PreCloseRow[]; pending: number; lastEvidence: string | null }

/**
 * Lo marcado por el Contador manda (incluso un «No cumplido» sobre una propuesta
 * automática). Sin marca, vale la propuesta del sistema; sin propuesta, queda pendiente.
 * «No aplica» sólo resuelve el ítem con justificación.
 */
export function computePreClose(saved: readonly SavedPreCloseItem[], proposals: Readonly<Record<string, PreCloseProposal | undefined>>): PreCloseResult {
    const byCode = new Map(saved.map((s) => [s.code, s]));
    const rows = PRE_CLOSE_ITEMS.map((def): PreCloseRow => {
        const m = byCode.get(def.code);
        const proposal = proposals[def.code] ?? null;
        const state = m ? m.state : proposal?.state ?? null;
        const source = m ? "MANUAL" as const : proposal ? "AUTO" as const : null;
        const justification = m ? m.justification : proposal?.state === "NA" ? proposal.reason : null;
        const resolved = state === "DONE" || (state === "NA" && !!justification?.trim());
        return { ...def, state, source, justification, proposal, pending: !resolved };
    });
    const lastEvidence = saved.map((s) => s.updatedAt).sort().at(-1) ?? null;
    return { rows, pending: rows.filter((r) => r.pending).length, lastEvidence };
}

// ——— Huella de lo que revisa el Contador ———

/** Las cifras y textos de los estados, anexos y notas (sin la Memoria ni el informe, que tienen su propia huella). */
export interface ReviewedPapers { paper: unknown; equity: unknown; annexes: unknown; cashFlow: unknown; relatedParties: unknown; notes: unknown }

export const reviewHash = (p: ReviewedPapers): string =>
    createHash("sha256").update(JSON.stringify({ v: 1, paper: p.paper, equity: p.equity, annexes: p.annexes, cashFlow: p.cashFlow, relatedParties: p.relatedParties, notes: p.notes })).digest("hex");

// ——— Bloqueos de las piezas ———

interface IssueControl { ok: boolean; label: string; detail?: string }
export interface IssuePaper { issues?: { level: string; message: string }[]; controls?: IssueControl[] }
const PAPER_NAMES: Record<string, string> = { paper: "Estados básicos", equity: "Evolución del PN", annexes: "Anexos", cashFlow: "Flujo de efectivo", relatedParties: "Partes relacionadas", notes: "Notas" };

/** Controles cruzados fallidos y avisos bloqueantes de cada pieza (tolerancia $0,00, §10). */
export function blockingIssues(p: Record<string, IssuePaper | null | undefined>): string[] {
    const out: string[] = [];
    for (const [k, x] of Object.entries(p)) {
        if (!x) continue;
        const name = PAPER_NAMES[k] ?? k;
        for (const i of x.issues ?? []) if (i.level === "BLOCK") out.push(`${name}: ${i.message}`);
        for (const c of x.controls ?? []) if (!c.ok) out.push(`${name}: control «${c.label}» con diferencia${c.detail ? ` (${c.detail})` : ""}`);
    }
    return [...new Set(out)];
}

// ——— Estados del documento ———

export const DOC_STATUSES = ["DRAFT", "REVIEWED", "APPROVED", "ISSUED"] as const;
export type DocStatus = (typeof DOC_STATUSES)[number];
export const DOC_STATUS_LABEL: Record<DocStatus, string> = { DRAFT: "BORRADOR", REVIEWED: "REVISADO", APPROVED: "APROBADO", ISSUED: "EMITIDO" };

export interface DocStatusInput {
    /** Controles cruzados fallidos y avisos bloqueantes de estados, anexos y notas. */
    blockingIssues: string[];
    /** Datos de la entidad faltantes (E1). */
    missingData: string[];
    preClose: PreCloseResult;
    contentHash: string;
    review: { reviewedHash: string; reviewedAt: string } | null;
    memoria: { status: "DRAFT" | "APPROVED" | "OUTDATED" };
    auditReport: { status: "DRAFT" | "ISSUED" | "OUTDATED" };
    activeIssue: { version: number; contentHash: string; issuedAt: string } | null;
}

export interface DocStatusView {
    status: DocStatus;
    /** Lo que falta para cada paso (vacío = se puede dar). */
    blockers: { review: string[]; approve: string[]; issue: string[] };
    canReview: boolean;
    canIssue: boolean;
    /** La revisión guardada ya no coincide con las cifras (vuelve a BORRADOR). */
    reviewOutdated: boolean;
    /** Emitido, pero algo cambió después: hay que anular y emitir otra versión. */
    issuedOutdated: boolean;
}

export function computeDocStatus(i: DocStatusInput): DocStatusView {
    const review: string[] = [
        ...i.blockingIssues,
        ...i.missingData.map((m) => `Falta cargar: ${m}`),
        ...(i.preClose.pending ? [`Checklist de pre-cierre: ${i.preClose.pending} ${i.preClose.pending === 1 ? "ítem pendiente" : "ítems pendientes"}`] : []),
    ];
    const reviewOutdated = !!i.review && i.review.reviewedHash !== i.contentHash;
    const reviewed = !!i.review && !reviewOutdated && review.length === 0;
    const approve: string[] = [
        ...(reviewed ? [] : ["Falta la revisión del Contador (estado REVISADO)"]),
        ...(i.memoria.status === "APPROVED" ? [] : [i.memoria.status === "OUTDATED" ? "La Memoria cambió después de aprobada: volvé a aprobarla" : "Falta la aprobación de la Memoria por la administración"]),
    ];
    const approved = approve.length === 0;
    const issue: string[] = [
        ...(approved ? [] : ["Falta el estado APROBADO"]),
        ...(i.auditReport.status === "ISSUED" ? [] : [i.auditReport.status === "OUTDATED" ? "El informe del auditor cambió después de fechado: volvé a registrar la fecha" : "Falta la opinión y la fecha del informe del auditor"]),
        ...(i.activeIssue ? [`Ya hay una emisión vigente (versión ${i.activeIssue.version}): anulala para emitir otra`] : []),
    ];
    const status: DocStatus = i.activeIssue ? "ISSUED" : approved ? "APPROVED" : reviewed ? "REVIEWED" : "DRAFT";
    return {
        status,
        blockers: { review, approve, issue },
        canReview: review.length === 0 && !i.activeIssue,
        canIssue: issue.length === 0,
        reviewOutdated,
        issuedOutdated: !!i.activeIssue && i.activeIssue.contentHash !== i.contentHash,
    };
}

// ——— Validación de lo que manda la pantalla ———

export class IssuanceInputError extends Error {
    constructor(message: string, readonly field: string) { super(message); }
}

export function preCloseInput(raw: unknown): { code: string; state: PreCloseState | null; justification: string | null } {
    const b = (raw ?? {}) as Record<string, unknown>;
    if (typeof b.code !== "string" || !PRE_CLOSE_CODES.includes(b.code)) throw new IssuanceInputError("Ítem del checklist inválido.", "code");
    if (b.state !== null && !(PRE_CLOSE_STATES as readonly unknown[]).includes(b.state)) throw new IssuanceInputError("Estado inválido: Cumplido, No cumplido o No aplica.", "state");
    const justification = typeof b.justification === "string" && b.justification.trim() ? b.justification.trim() : null;
    if (justification && justification.length > 1000) throw new IssuanceInputError("La justificación admite hasta 1000 caracteres.", "justification");
    if (b.state === "NA" && !justification) throw new IssuanceInputError("«No aplica» necesita la justificación del Contador.", "justification");
    return { code: b.code, state: b.state as PreCloseState | null, justification };
}

export function revokeReasonInput(raw: unknown): string {
    const r = typeof raw === "string" ? raw.trim() : "";
    if (r.length < 5) throw new IssuanceInputError("Indicá el motivo de la anulación.", "reason");
    if (r.length > 1000) throw new IssuanceInputError("El motivo admite hasta 1000 caracteres.", "reason");
    return r;
}

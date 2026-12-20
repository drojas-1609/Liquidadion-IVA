import { describe, it, expect } from "vitest";
import {
    IssuanceInputError, PRE_CLOSE_ITEMS, blockingIssues, computeDocStatus, computePreClose, preCloseInput, reviewHash, revokeReasonInput,
    type DocStatusInput, type PreCloseResult,
} from "@/lib/eecc/issuance";

/** EECC E5d: checklist de pre-cierre (§6) y estados del documento (§12). Datos sintéticos. */

const allDone = (): PreCloseResult => computePreClose(PRE_CLOSE_ITEMS.map((i) => ({ code: i.code, state: "DONE" as const, justification: null, updatedAt: "1995-04-01T12:00:00.000Z" })), {});
const papers = { paper: { a: 1 }, equity: {}, annexes: {}, cashFlow: {}, relatedParties: {}, notes: { n: "texto" } };
const base = (over: Partial<DocStatusInput> = {}): DocStatusInput => ({
    blockingIssues: [], missingData: [], preClose: allDone(), contentHash: reviewHash(papers),
    review: null, memoria: { status: "DRAFT" }, auditReport: { status: "DRAFT" }, activeIssue: null, ...over,
});

describe("EECC E5d · checklist de pre-cierre", () => {
    it("tiene los 15 controles de la especificación, en orden", () => {
        expect(PRE_CLOSE_ITEMS.map((i) => i.code)).toEqual(Array.from({ length: 15 }, (_, k) => `C${k + 1}`));
        expect(PRE_CLOSE_ITEMS.filter((i) => i.blocks === "IF_APPLIES").map((i) => i.code)).toEqual(["C3", "C8", "C11", "C14"]);
    });

    it("sin marcas queda todo pendiente; la propuesta automática resuelve y lo marcado por el Contador manda", () => {
        expect(computePreClose([], {}).pending).toBe(15);
        const r = computePreClose(
            [{ code: "C12", state: "NOT_DONE", justification: null, updatedAt: "1995-04-02T10:00:00.000Z" }],
            { C12: { state: "DONE", reason: "Índice cargado." }, C4: { state: "DONE", reason: "Amortizaciones registradas." }, C13: { state: "NA", reason: "Primer ejercicio." } },
        );
        const row = (c: string) => r.rows.find((x) => x.code === c)!;
        expect(row("C4")).toMatchObject({ state: "DONE", source: "AUTO", pending: false });
        expect(row("C13")).toMatchObject({ state: "NA", source: "AUTO", justification: "Primer ejercicio.", pending: false });
        expect(row("C12")).toMatchObject({ state: "NOT_DONE", source: "MANUAL", pending: true });
        expect(r.pending).toBe(13);
        expect(r.lastEvidence).toBe("1995-04-02T10:00:00.000Z");
    });

    it("«No aplica» sólo resuelve con justificación", () => {
        const r = computePreClose([{ code: "C2", state: "NA", justification: "  ", updatedAt: "x" }, { code: "C3", state: "NA", justification: "Sin bienes de cambio.", updatedAt: "y" }], {});
        expect(r.rows.find((x) => x.code === "C2")!.pending).toBe(true);
        expect(r.rows.find((x) => x.code === "C3")!.pending).toBe(false);
    });

    it("valida lo que manda la pantalla", () => {
        expect(preCloseInput({ code: "C5", state: "DONE", justification: " " })).toEqual({ code: "C5", state: "DONE", justification: null });
        expect(preCloseInput({ code: "C5", state: null })).toEqual({ code: "C5", state: null, justification: null });
        expect(() => preCloseInput({ code: "C16", state: "DONE" })).toThrow(IssuanceInputError);
        expect(() => preCloseInput({ code: "C1", state: "OK" })).toThrow(IssuanceInputError);
        expect(() => preCloseInput({ code: "C1", state: "NA" })).toThrow(/justificación/);
        expect(() => preCloseInput({ code: "C1", state: "NA", justification: "x".repeat(1001) })).toThrow(IssuanceInputError);
        expect(revokeReasonInput("  Error en la nota 3  ")).toBe("Error en la nota 3");
        expect(() => revokeReasonInput("no")).toThrow(/motivo/);
    });
});

describe("EECC E5d · estados del documento", () => {
    it("BORRADOR mientras haya controles fallidos, datos faltantes o ítems pendientes", () => {
        const s = computeDocStatus(base({ blockingIssues: ["Estados básicos: falta el AXI"], missingData: ["CUIT de la sociedad"], preClose: computePreClose([], {}) }));
        expect(s.status).toBe("DRAFT");
        expect(s.canReview).toBe(false);
        expect(s.blockers.review).toEqual(["Estados básicos: falta el AXI", "Falta cargar: CUIT de la sociedad", "Checklist de pre-cierre: 15 ítems pendientes"]);
        expect(s.canIssue).toBe(false);
    });

    it("REVISADO → APROBADO (Memoria aprobada) → listo para emitir con el informe fechado → EMITIDO", () => {
        const h = reviewHash(papers);
        expect(computeDocStatus(base()).canReview).toBe(true);
        const reviewed = computeDocStatus(base({ review: { reviewedHash: h, reviewedAt: "1995-04-05T00:00:00Z" } }));
        expect(reviewed.status).toBe("REVIEWED");
        expect(reviewed.blockers.approve).toEqual(["Falta la aprobación de la Memoria por la administración"]);
        const approved = computeDocStatus(base({ review: { reviewedHash: h, reviewedAt: "x" }, memoria: { status: "APPROVED" } }));
        expect(approved.status).toBe("APPROVED");
        expect(approved.canIssue).toBe(false);
        expect(approved.blockers.issue).toEqual(["Falta la opinión y la fecha del informe del auditor"]);
        const ready = computeDocStatus(base({ review: { reviewedHash: h, reviewedAt: "x" }, memoria: { status: "APPROVED" }, auditReport: { status: "ISSUED" } }));
        expect(ready.canIssue).toBe(true);
        const issued = computeDocStatus(base({ review: { reviewedHash: h, reviewedAt: "x" }, memoria: { status: "APPROVED" }, auditReport: { status: "ISSUED" }, activeIssue: { version: 1, contentHash: h, issuedAt: "x" } }));
        expect(issued).toMatchObject({ status: "ISSUED", canIssue: false, canReview: false, issuedOutdated: false });
    });

    it("un cambio en las cifras deja la revisión sin efecto y avisa si ya estaba emitido", () => {
        const old = reviewHash({ ...papers, notes: { n: "otro texto" } });
        const s = computeDocStatus(base({ review: { reviewedHash: old, reviewedAt: "x" }, memoria: { status: "APPROVED" }, auditReport: { status: "ISSUED" } }));
        expect(s).toMatchObject({ status: "DRAFT", reviewOutdated: true, canIssue: false });
        const e = computeDocStatus(base({ activeIssue: { version: 2, contentHash: old, issuedAt: "x" } }));
        expect(e).toMatchObject({ status: "ISSUED", issuedOutdated: true });
        expect(e.blockers.issue).toContain("Ya hay una emisión vigente (versión 2): anulala para emitir otra");
    });

    it("una Memoria o un informe sin efecto lo dicen así", () => {
        const h = reviewHash(papers);
        const s = computeDocStatus(base({ review: { reviewedHash: h, reviewedAt: "x" }, memoria: { status: "OUTDATED" }, auditReport: { status: "OUTDATED" } }));
        expect(s.blockers.approve).toEqual(["La Memoria cambió después de aprobada: volvé a aprobarla"]);
        expect(s.blockers.issue).toContain("El informe del auditor cambió después de fechado: volvé a registrar la fecha");
    });

    it("la huella cambia con cualquier cifra o texto revisado", () => {
        expect(reviewHash(papers)).toBe(reviewHash({ ...papers }));
        expect(reviewHash(papers)).not.toBe(reviewHash({ ...papers, paper: { a: 2 } }));
    });

    it("junta controles fallidos y avisos bloqueantes de cada pieza, sin repetir", () => {
        expect(blockingIssues({
            paper: { issues: [{ level: "BLOCK", message: "Falta el AXI" }, { level: "WARN", message: "aviso" }], controls: [{ ok: true, label: "X1" }] },
            equity: { controls: [{ ok: false, label: "X4", detail: "10.00 vs 0.00" }] },
            notes: { issues: [{ level: "BLOCK", message: "Falta el AXI" }] },
            annexes: null,
        })).toEqual(["Estados básicos: Falta el AXI", "Evolución del PN: control «X4» con diferencia (10.00 vs 0.00)", "Notas: Falta el AXI"]);
    });
});

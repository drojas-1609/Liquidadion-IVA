import { describe, it, expect } from "vitest";
import {
    AuditReportInputError, auditDecisionsInput, computeAuditReport, emptyAuditDecisions, reportDateInput, sipaFigures,
    type AuditReportInput, type SipaAccount,
} from "@/lib/eecc/audit-report";

// Datos sintéticos: ninguna cifra ni nombre corresponde a un cliente real.
const SS: SipaAccount = { id: "acc_ss", code: "2.03.01", name: "Aportes y contribuciones SS a pagar", balance: "-5000.00", closeMonthCredits: "2000.00" };
const OS: SipaAccount = { id: "acc_os", code: "2.03.02", name: "Obra social a pagar", balance: "-800.00", closeMonthCredits: "800.00" };
const AUDITOR = { fullName: "Auditora Sintética", title: "Contadora Pública", registration: "Mat. sintética", cuit: "27-00000000-0" };
function base(over: Partial<AuditReportInput> = {}): AuditReportInput {
    return {
        entity: { name: "SOCIEDAD SINTÉTICA SAS", legalForm: "SAS", cuit: "30-00000000-0", address: "Calle Falsa 123", locality: "Ciudad Sintética", province: "Santa Cruz" },
        fiscalYear: { startDate: "2025-01-01", endDate: "2025-12-31" },
        norms: { standard: "Resolución Técnica N° 54 de la FACPCE", council: "Consejo Profesional Sintético" },
        documents: { lastNote: 12, annexRange: "I a VI" },
        figures: { result: "1000.00", equity: "5000.00", currentAssets: "4000.00", currentLiabilities: "2000.00" },
        goingConcernNote: 2,
        sipaCandidates: [SS, OS],
        memoria: { status: "APPROVED", approvedOn: "2026-03-10" },
        lastEntryChange: "2026-03-01",
        decisions: {
            ...emptyAuditDecisions(), opinion: "FAVORABLE", booksTranscribed: true, sipaAccountIds: ["acc_ss"],
            amlNormText: "la norma profesional sintética de prueba", place: "Ciudad Sintética",
        },
        issue: { reportDate: null, issuedHash: null },
        auditor: AUDITOR,
        ...over,
    };
}
const text = (v: ReturnType<typeof computeAuditReport>) => v.blocks.flatMap((b) => (b.kind === "paragraph" || b.kind === "heading" ? [b.text] : [])).join("\n");

describe("EECC E5c · informe del auditor (cálculo)", () => {
    it("pasivo SIPA: saldo acreedor; no exigible = devengado en el mes de cierre con tope; el auditor puede corregir", () => {
        expect(sipaFigures([SS, OS], ["acc_ss"], null)).toMatchObject({ total: "5000.00", exigible: "3000.00", notDue: "2000.00", overridden: false });
        expect(sipaFigures([SS, OS], ["acc_ss", "acc_os"], null)).toMatchObject({ total: "5800.00", exigible: "3000.00", notDue: "2800.00" });
        expect(sipaFigures([{ ...SS, closeMonthCredits: "9000.00" }], ["acc_ss"], null)).toMatchObject({ exigible: "0.00", notDue: "5000.00" });
        expect(sipaFigures([SS], ["acc_ss"], "4000.00")).toMatchObject({ exigible: "4000.00", notDue: "1000.00", proposedExigible: "3000.00", overridden: true });
        expect(sipaFigures([SS], [], null)).toMatchObject({ total: "0.00", exigible: "0.00" });
    });

    it("opinión favorable completa: destinatarios SAS, norma y Consejo, SIPA y lavado de activos; listo para fechar", () => {
        const v = computeAuditReport(base());
        const t = text(v);
        expect(v.missing).toEqual([]);
        expect(t).toContain("Señores Socios y Administrador de\nSOCIEDAD SINTÉTICA SAS");
        expect(t).toContain("Domicilio legal: Calle Falsa 123, Ciudad Sintética, Provincia de Santa Cruz");
        expect(t).toContain("las notas explicativas 1 a 12 y los anexos I a VI");
        expect(t).toContain("(Resolución Técnica N° 54 de la FACPCE, adoptada por el Consejo Profesional Sintético)");
        expect(t).toContain("del Código de Ética del Consejo Profesional Sintético");
        expect(t).toContain("ascendía a $5.000,00, de los cuales $3.000,00 eran exigibles y $2.000,00 no exigibles a dicha fecha");
        expect(t).toContain("previstos en la norma profesional sintética de prueba.");
        expect(t).toContain("No tengo nada que informar al respecto.");
        expect(v.minDate).toBe("2026-03-10");
        expect(v.status).toBe("DRAFT");
        expect(v.blocks.at(-1)).toMatchObject({ text: "Ciudad Sintética, [INFORMACIÓN FALTANTE: fecha del informe (la fija el auditor)]" });
    });

    it("SA: accionistas y directores, Directorio y Memoria del Directorio", () => {
        const t = text(computeAuditReport(base({ entity: { ...base().entity, legalForm: "SA", name: "SINTÉTICA SA" } })));
        expect(t).toContain("Señores Accionistas y Directores de");
        expect(t).toContain("La otra información comprende la Memoria del Directorio. El Directorio es responsable");
    });

    it("lo que decide el auditor nunca lo decide el sistema: sin opinión, libros, SIPA, norma ni lugar no se fecha", () => {
        const v = computeAuditReport(base({ decisions: emptyAuditDecisions(), auditor: null, memoria: { status: "DRAFT", approvedOn: null } }));
        expect(v.missing).toEqual(expect.arrayContaining([
            "tipo de opinión (la decide el auditor)", expect.stringContaining("Inventarios y Balances"), "cuentas del pasivo SIPA (las elige el auditor)",
            expect.stringContaining("lavado de activos"), expect.stringContaining("aprobación de la Memoria"), "auditor asignado al ejercicio", "lugar del informe",
        ]));
        expect(computeAuditReport(base({ norms: { standard: null, council: null } })).missing).toEqual(expect.arrayContaining([expect.stringContaining("norma contable adoptada")]));
    });

    it("opinión modificada: el párrafo y el fundamento los redacta el auditor", () => {
        const q = computeAuditReport(base({ decisions: { ...base().decisions, opinion: "QUALIFIED" } }));
        expect(q.missing).toEqual(expect.arrayContaining([expect.stringContaining("párrafo de opinión modificada"), expect.stringContaining("fundamento de la opinión modificada")]));
        expect(text(q)).toContain("Opinión con salvedades");
        const ok = computeAuditReport(base({ decisions: { ...base().decisions, opinion: "QUALIFIED", opinionText: "En mi opinión, excepto por …", basisText: "No obtuve evidencia sobre …" } }));
        expect(ok.missing).toEqual([]);
        expect(text(ok)).toContain("una base suficiente y adecuada para mi opinión con salvedades.");
        const dis = text(computeAuditReport(base({ decisions: { ...base().decisions, opinion: "DISCLAIMER", opinionText: "No expreso una opinión …", basisText: "No pude …" } })));
        expect(dis).toContain("Fui contratado para auditar");
        expect(dis).not.toContain("otra información");
    });

    it("empresa en funcionamiento: el sistema propone el párrafo con los importes; el auditor decide", () => {
        const loss = base({ figures: { result: "-3000.00", equity: "-500.00", currentAssets: "1000.00", currentLiabilities: "1800.00" } });
        const undecided = computeAuditReport(loss);
        expect(undecided.goingConcern.uncertainty).toBe(true);
        expect(undecided.missing).toEqual([expect.stringContaining("empresa en funcionamiento")]);
        expect(text(undecided)).toContain("la Sociedad incurrió en una pérdida neta de $3.000,00 durante el ejercicio finalizado el 31 de diciembre de 2025, su patrimonio neto a esa fecha es negativo en $500,00 y su pasivo corriente supera a su activo corriente en $800,00");
        const no = computeAuditReport({ ...loss, decisions: { ...loss.decisions, goingConcern: false } });
        expect(text(no)).not.toContain("Incertidumbre significativa");
        expect(no.warnings).toEqual([expect.stringContaining("bajo responsabilidad del auditor")]);
        expect(computeAuditReport(base()).goingConcern.uncertainty).toBe(false);
    });

    it("énfasis empieza con «Sin modificar mi opinión»; otra información con incongruencia", () => {
        const t = text(computeAuditReport(base({ decisions: { ...base().decisions, emphasisText: "Llamo la atención sobre la nota 9.", otherInfoText: "La Memoria informa ventas distintas de las del estado de resultados." } })));
        expect(t).toContain("Sin modificar mi opinión, llamo la atención sobre la nota 9.");
        expect(t).toContain("La Memoria informa ventas distintas de las del estado de resultados.");
        expect(t).not.toContain("No tengo nada que informar al respecto.");
    });

    it("fecha: huella del texto; si cambia el texto, la Memoria o un asiento posterior, queda sin efecto", () => {
        const draft = computeAuditReport(base());
        const issued = computeAuditReport(base({ issue: { reportDate: "2026-03-15", issuedHash: draft.hash } }));
        expect(issued).toMatchObject({ status: "ISSUED", reportDate: "2026-03-15" });
        expect(issued.blocks.at(-1)).toMatchObject({ text: "Ciudad Sintética, 15 de marzo de 2026." });
        const changed = computeAuditReport(base({ decisions: { ...base().decisions, otherMattersText: "Otra cuestión." }, issue: { reportDate: "2026-03-15", issuedHash: draft.hash } }));
        expect(changed.status).toBe("OUTDATED");
        expect(computeAuditReport(base({ lastEntryChange: "2026-03-20", issue: { reportDate: "2026-03-15", issuedHash: draft.hash } })).status).toBe("OUTDATED");
        expect(computeAuditReport(base({ memoria: { status: "OUTDATED", approvedOn: null }, issue: { reportDate: "2026-03-15", issuedHash: draft.hash } })).status).toBe("OUTDATED");
    });

    it("validación de decisiones y de la fecha", () => {
        const ids = ["acc_ss", "acc_os"];
        expect(auditDecisionsInput({ opinion: "ADVERSE", goingConcern: false, sipaAccountIds: ["acc_ss"], sipaExigible: "10.5", place: " X ", emphasisText: "" }, ids))
            .toEqual({ opinion: "ADVERSE", goingConcern: false, sipaAccountIds: ["acc_ss"], sipaExigible: "10.50", place: "X", emphasisText: null });
        expect(() => auditDecisionsInput({ opinion: "OTRA" }, ids)).toThrow(AuditReportInputError);
        expect(() => auditDecisionsInput({ sipaAccountIds: ["ajena"] }, ids)).toThrow(AuditReportInputError);
        expect(() => auditDecisionsInput({ sipaAccountIds: ["acc_ss", "acc_ss"] }, ids)).toThrow(AuditReportInputError);
        expect(() => auditDecisionsInput({ sipaExigible: "-1" }, ids)).toThrow(AuditReportInputError);
        expect(() => auditDecisionsInput({ amlNormText: "x".repeat(501) }, ids)).toThrow(AuditReportInputError);
        expect(() => auditDecisionsInput({ goingConcern: "sí" }, ids)).toThrow(AuditReportInputError);
        expect(reportDateInput("2026-03-15", "2026-03-10", "2026-04-01")).toBe("2026-03-15");
        expect(() => reportDateInput("2026-03-09", "2026-03-10", "2026-04-01")).toThrow(/no puede ser anterior al 10\/03\/2026/);
        expect(() => reportDateInput("2026-04-02", "2026-03-10", "2026-04-01")).toThrow(AuditReportInputError);
        expect(() => reportDateInput("2026-02-30", null, "2026-04-01")).toThrow(AuditReportInputError);
    });
});

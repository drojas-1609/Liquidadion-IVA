import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import {
    approvalDateInput, computeMemoria, emptyMemoriaTexts, memoriaTextsInput, monthsBetween, ratio, MemoriaInputError,
    type MemoriaInput,
} from "@/lib/eecc/memoria";

// Datos sintéticos: ninguna cifra ni nombre corresponde a un cliente real.
const D = (v: string | number) => new Prisma.Decimal(v);
const fig = (o: Partial<Record<string, string>> = {}) => ({
    currentAssets: "600.00", nonCurrentAssets: "400.00", assets: "1000.00",
    currentLiabilities: "300.00", nonCurrentLiabilities: "100.00", liabilities: "400.00", equity: "600.00", ...o,
});
function base(over: Partial<MemoriaInput> = {}): MemoriaInput {
    return {
        entity: { name: "SOCIEDAD SINTÉTICA SRL", legalForm: "SRL", mainActivity: "la prestación de servicios sintéticos." },
        fiscalYear: { number: 3, startDate: "2025-01-01", endDate: "2025-12-31" },
        comparative: { startDate: "2024-01-01", endDate: "2024-12-31" },
        figures: { ...fig(), prior: fig({ equity: "500.00", liabilities: "500.00" }) },
        er: [
            { key: "SALES", label: "Ingresos por servicios", current: "1200.00", prior: "1000.00", subtotal: false },
            { key: "COST", label: "Costo de los servicios", current: "-700.00", prior: "-600.00", subtotal: false },
            { key: "GROSS", label: "Ganancia bruta", current: "500.00", prior: "400.00", subtotal: true },
            { key: "ADMIN", label: "Gastos de administración", current: "-400.00", prior: "-300.00", subtotal: false },
            { key: "RESULT", label: "Ganancia (pérdida) del ejercicio", current: "100.00", prior: "100.00", subtotal: true },
        ],
        expenses: [{ label: "Sueldos y cargas sociales", total: "600.00" }, { label: "Alquileres", total: "120.00" }],
        equityClose: { capital: "1000.00", capitalAdj: "0.00", legalReserve: "0.00", otherReserves: "0.00", retained: "-400.00" },
        retainedOpening: "-500.00",
        documents: { lastNote: 12, annexRange: "I a IV", synthetic: false },
        goingConcernNote: 2,
        contributionsNote: null,
        facts: [],
        subsequent: [],
        pendingCapitalization: [],
        texts: { ...emptyMemoriaTexts(), outlook: "Mantener el nivel de actividad.", place: "Ciudad Sintética" },
        approval: { approvedOn: null, approvedHash: null },
        ...over,
    };
}
const texts = (m: ReturnType<typeof computeMemoria>) => m.blocks.flatMap((b) => (b.kind === "paragraph" || b.kind === "heading" ? [b.text] : []));

describe("EECC E5b · Memoria (cálculo)", () => {
    it("formatos auxiliares: meses del ejercicio y cocientes con división por cero", () => {
        expect(monthsBetween("2025-01-01", "2025-12-31")).toBe(12);
        expect(monthsBetween("2025-04-01", "2025-12-31")).toBe(9);
        expect(ratio(D(600), D(300))).toBe("2,00");
        expect(ratio(D(400), D(1000), true)).toBe("40,0%");
        expect(ratio(D(1), D(0))).toBe("—");
    });

    it("SRL: socios y reunión de socios; SA: accionistas y asamblea", () => {
        const srl = texts(computeMemoria(base()));
        expect(srl[0]).toBe("Señores Socios de SOCIEDAD SINTÉTICA SRL:");
        expect(srl[1]).toContain("la Administración somete a su consideración la presente Memoria");
        expect(srl[1]).toContain("las notas 1 a 12, los anexos I a IV y el informe del auditor independiente");
        const sa = texts(computeMemoria(base({ entity: { name: "SINTÉTICA SA", legalForm: "SA", mainActivity: "x" }, er: base().er.map((r) => (r.key === "RESULT" ? { ...r, current: "-50.00" } : r)) })));
        expect(sa[0]).toBe("Señores Accionistas de SINTÉTICA SA:");
        expect(sa.join(" ")).toContain("El Directorio propone a la Asamblea de Accionistas");
    });

    it("actividad: ingresos y promedio mensual contra el ejercicio anterior", () => {
        const t = texts(computeMemoria(base())).join("\n");
        expect(t).toContain("La Sociedad se dedica a la prestación de servicios sintéticos.");
        expect(t).toContain("Los ingresos del ejercicio fueron de $1.200,00. El promedio mensual de ingresos fue de $100,00, un 20,0% más en términos reales");
    });

    it("tablas resumidas e indicadores con columna del ejercicio anterior", () => {
        const m = computeMemoria(base());
        const tables = m.blocks.filter((b) => b.kind === "table");
        expect(tables).toHaveLength(3);
        const ind = tables[2];
        if (ind.kind !== "table") throw Error();
        expect(ind.rows[0].cells).toEqual(["Liquidez corriente (activo corriente / pasivo corriente)", "2,00", "2,00"]);
        expect(ind.rows[1].cells).toEqual(["Solvencia (patrimonio neto / pasivo)", "1,50", "1,00"]);
        expect(ind.rows[3].cells[1]).toBe("40,0%");
    });

    it("ganancia que absorbe pérdidas acumuladas: no hay reserva legal", () => {
        const t = texts(computeMemoria(base())).join("\n");
        expect(t).toContain("absorbe pérdidas acumuladas de ejercicios anteriores; no corresponde constituir reserva legal");
    });

    it("ganancia con resultados acumulados positivos: 5 % a reserva legal y destino del saldo obligatorio", () => {
        const m = computeMemoria(base({ retainedOpening: "0.00", equityClose: { capital: "1000.00", capitalAdj: "0.00", legalReserve: "0.00", otherReserves: "0.00", retained: "100.00" } }));
        expect(texts(m).join("\n")).toContain("La Administración propone destinar $5,00 a la reserva legal");
        expect(m.missing).toEqual([expect.stringContaining("destino del saldo del resultado")]);
        // Tope del 20 % del capital: con la reserva completa no se propone nada.
        const full = computeMemoria(base({ retainedOpening: "0.00", equityClose: { capital: "1000.00", capitalAdj: "0.00", legalReserve: "200.00", otherReserves: "0.00", retained: "100.00" } }));
        expect(texts(full).join("\n")).toContain("La reserva legal ya alcanza el 20 %");
    });

    it("pérdida: continuidad con la nota y alerta arts. 94/206 que exige posición y decisión del contador", () => {
        const loss = base({
            er: base().er.map((r) => (r.key === "RESULT" ? { ...r, current: "-300.00" } : r)),
            equityClose: { capital: "1000.00", capitalAdj: "0.00", legalReserve: "0.00", otherReserves: "0.00", retained: "-600.00" },
        });
        const m = computeMemoria(loss);
        expect(m.alert.active).toBe(true);
        expect(m.alert.decisionMissing).toBe(true);
        expect(texts(m).join("\n")).toContain("tal como se informa en la Nota 2");
        expect(m.missing).toEqual(expect.arrayContaining([expect.stringContaining("arts. 94 inc. 5 y 206"), expect.stringContaining("decisión del contador")]));
        const ok = computeMemoria({ ...loss, texts: { ...loss.texts, lgsPosition: "Los socios aportarán fondos.", lgsNoteInEecc: true } });
        expect(ok.missing).toEqual([]);
        // Por debajo del umbral (50 % del capital) no hay alerta.
        expect(computeMemoria({ ...loss, equityClose: { ...loss.equityClose, retained: "-450.00" } }).alert.active).toBe(false);
    });

    it("hechos del ejercicio y posteriores; capitalización de aportes pendiente", () => {
        const m = computeMemoria(base({
            facts: [{ date: "2025-05-10", text: "Aporte irrevocable de Socio Sintético", amount: "300.00", nominal: true }],
            subsequent: [{ date: "2026-02-01", text: "Acta de reunión de socios: aumento de capital", amount: null, nominal: false }],
            pendingCapitalization: [{ date: "2025-05-10", amount: "300.00", terms: "capitalizar en la próxima reunión de socios." }],
            contributionsNote: 9,
        }));
        const tables = m.blocks.filter((b) => b.kind === "table");
        expect(tables[3]).toMatchObject({ rows: [{ cells: ["10/05/2025", "Aporte irrevocable de Socio Sintético", "$300,00 nominales"] }] });
        expect(tables[4]).toMatchObject({ rows: [{ cells: ["01/02/2026", "Acta de reunión de socios: aumento de capital", ""] }] });
        expect(texts(m).join("\n")).toContain("(Nota 9) prevén: capitalizar en la próxima reunión de socios.");
    });

    it("aprobación: la huella del texto aprobado; si cambia, la aprobación queda sin efecto", () => {
        const draft = computeMemoria(base());
        expect(draft.status).toBe("DRAFT");
        expect(draft.blocks.at(-1)).toMatchObject({ text: "Ciudad Sintética, [INFORMACIÓN FALTANTE: fecha de aprobación por la administración]" });
        const ok = computeMemoria(base({ approval: { approvedOn: "2026-03-15", approvedHash: draft.hash } }));
        expect(ok.status).toBe("APPROVED");
        expect(ok.hash).toBe(draft.hash);
        expect(ok.blocks.at(-1)).toMatchObject({ text: "Ciudad Sintética, 15 de marzo de 2026." });
        const changed = computeMemoria(base({ texts: { ...base().texts, closingText: "Gracias." }, approval: { approvedOn: "2026-03-15", approvedHash: draft.hash } }));
        expect(changed.status).toBe("OUTDATED");
        expect(changed.approvedOn).toBeNull();
    });

    it("sin perspectivas ni lugar no se aprueba", () => {
        const m = computeMemoria(base({ texts: emptyMemoriaTexts() }));
        expect(m.missing).toEqual(expect.arrayContaining([expect.stringContaining("perspectivas"), "lugar de la Memoria"]));
        expect(texts(m).join("\n")).toContain("[INFORMACIÓN FALTANTE: medidas y plan de la administración");
    });

    it("validación de textos, lugar, decisión y fecha", () => {
        expect(memoriaTextsInput({ outlook: "  a\r\nb  ", feesProposal: "", place: " Ciudad ", lgsNoteInEecc: false })).toEqual({ outlook: "a\nb", feesProposal: null, place: "Ciudad", lgsNoteInEecc: false });
        expect(() => memoriaTextsInput({ outlook: "x".repeat(4001) })).toThrow(MemoriaInputError);
        expect(() => memoriaTextsInput({ place: "a\nb" })).toThrow(MemoriaInputError);
        expect(() => memoriaTextsInput({ outlook: "a\u0007" })).toThrow(MemoriaInputError);
        expect(() => memoriaTextsInput({ lgsNoteInEecc: "sí" })).toThrow(MemoriaInputError);
        expect(() => memoriaTextsInput([])).toThrow(MemoriaInputError);
        expect(approvalDateInput("2026-03-15", "2025-12-31", "2026-04-01")).toBe("2026-03-15");
        expect(() => approvalDateInput("2025-12-31", "2025-12-31", "2026-04-01")).toThrow(MemoriaInputError);
        expect(() => approvalDateInput("2026-04-02", "2025-12-31", "2026-04-01")).toThrow(MemoriaInputError);
        expect(() => approvalDateInput("2026-02-30", "2025-12-31", "2026-04-01")).toThrow(MemoriaInputError);
    });
});

import { describe, it, expect } from "vitest";
import { D, ZERO } from "@/lib/decimal";
import { buildStatementsSheets, documentRefs, statementsPdf, type StatementsPdfInput, type StatementsPdfMeta } from "@/lib/eecc/statements-pdf";
import { computeMemoria, emptyMemoriaTexts, ESFL_MEMORIA_NOTICE, type MemoriaInput } from "@/lib/eecc/memoria";
import { computeAuditReport, emptyAuditDecisions, type AuditReportInput } from "@/lib/eecc/audit-report";
import { computeNotes, esflWording, type NotesInput } from "@/lib/eecc/notes";

/**
 * Etapa E6c — entidad sin fines de lucro (CENCyA 28): PDF de los estados,
 * Memoria adaptada (marcada para revisión), notas e informe del auditor.
 * Datos sintéticos: ninguna cifra ni nombre corresponde a un cliente real.
 */

const blockTexts = (blocks: { kind: string; text?: string }[]) => blocks.flatMap((b) => (b.kind === "paragraph" || b.kind === "heading" ? [b.text!] : []));

// ——— Memoria ———
const fig = { currentAssets: "600.00", nonCurrentAssets: "400.00", assets: "1000.00", currentLiabilities: "300.00", nonCurrentLiabilities: "100.00", liabilities: "400.00", equity: "600.00" };
function memoria(over: Partial<MemoriaInput> = {}): MemoriaInput {
    return {
        entity: { name: "ASOCIACIÓN CIVIL SINTÉTICA", legalForm: "CIVIL_ASSOCIATION", mainActivity: "la promoción de actividades culturales sintéticas.", nonProfit: true },
        fiscalYear: { number: 4, startDate: "2025-01-01", endDate: "2025-12-31" },
        comparative: null,
        figures: { ...fig, prior: null },
        er: [
            { key: "RES_GENERAL", label: "Recursos para fines generales", current: "1000.00", prior: null, subtotal: false },
            { key: "RES_SUBSIDY", label: "Subsidios recibidos", current: "200.00", prior: null, subtotal: false },
            { key: "ORD_GENERAL", label: "Gastos para fines generales", current: "-900.00", prior: null, subtotal: false },
            { key: "GROSS", label: "Superávit (déficit) bruto", current: "300.00", prior: null, subtotal: true },
            { key: "ADMIN", label: "Gastos de administración", current: "-150.00", prior: null, subtotal: false },
            { key: "RESULT", label: "Superávit (déficit) del ejercicio", current: "150.00", prior: null, subtotal: true },
        ],
        expenses: [{ label: "Sueldos y cargas sociales", total: "800.00" }],
        // Sin capital y con superávits no asignados negativos: en una sociedad dispararía la alerta de la Ley 19.550.
        equityClose: { capital: "0.00", capitalAdj: "0.00", legalReserve: "0.00", otherReserves: "0.00", retained: "-50.00" },
        retainedOpening: "-200.00",
        documents: { lastNote: 8, annexRange: "III a IX", synthetic: false },
        goingConcernNote: null,
        contributionsNote: null,
        facts: [],
        subsequent: [],
        pendingCapitalization: [],
        texts: { ...emptyMemoriaTexts(), outlook: "Continuar con las actividades del año.", place: "Ciudad Sintética" },
        approval: { approvedOn: null, approvedHash: null },
        ...over,
    };
}

describe("E6c · Memoria de una entidad sin fines de lucro", () => {
    it("asociados, Comisión Directiva y Asamblea; recursos y superávit; queda marcada para revisión", () => {
        const m = computeMemoria(memoria());
        const t = blockTexts(m.blocks);
        expect(t[0]).toBe("Señores Asociados de ASOCIACIÓN CIVIL SINTÉTICA:");
        expect(t[1]).toContain("la Comisión Directiva somete a su consideración la presente Memoria");
        expect(t[1]).toContain("el estado de recursos y gastos");
        const all = t.join(" ");
        expect(all).toContain("1. Actividad de la Entidad");
        expect(all).toContain("Los recursos del ejercicio fueron de $1.200,00.");
        expect(all).toContain("El ejercicio cerró con un superávit de $150,00.");
        expect(all).toContain("La Comisión Directiva propone a la Asamblea el siguiente destino para el superávit del ejercicio de $150,00");
        expect(all).not.toMatch(/reserva legal|19\.550|Sociedad|dividendo/);
        expect(m.alert.active).toBe(false);
        expect(m.missing).toContain("destino del superávit (superávits no asignados o reservados para fines específicos)");
        expect(m.reviewNotice).toBe(ESFL_MEMORIA_NOTICE);
    });

    it("una fundación se dirige al Consejo de Administración; el déficit queda en superávits no asignados", () => {
        const er = memoria().er.map((r) => (r.key === "RESULT" ? { ...r, current: "-80.00" } : r));
        const t = blockTexts(computeMemoria(memoria({ er, entity: { ...memoria().entity, legalForm: "FOUNDATION" } })).blocks).join(" ");
        expect(t).toContain("Señores miembros del Consejo de Administración de ASOCIACIÓN CIVIL SINTÉTICA:");
        expect(t).toContain("El Consejo de Administración dispone que el déficit del ejercicio de $80,00 se mantenga en superávits (déficits) no asignados.");
    });

    it("una sociedad no recibe el aviso de revisión", () => {
        expect(computeMemoria(memoria({ entity: { name: "SINTÉTICA SRL", legalForm: "SRL", mainActivity: "x", nonProfit: false } })).reviewNotice).toBeNull();
    });
});

// ——— Informe del auditor ———
function report(over: Partial<AuditReportInput> = {}): AuditReportInput {
    return {
        entity: { name: "ASOCIACIÓN CIVIL SINTÉTICA", legalForm: "CIVIL_ASSOCIATION", cuit: "30-00000000-0", address: "Calle Falsa 123", locality: "Ciudad Sintética", province: "Santa Cruz", nonProfit: true },
        combinedStatement: false,
        fiscalYear: { startDate: "2025-01-01", endDate: "2025-12-31" },
        norms: { standard: "Resolución Técnica N° 54 de la FACPCE", council: "Consejo Profesional Sintético" },
        documents: { lastNote: 8, annexRange: "III a IX" },
        figures: { result: "-100.00", equity: "5000.00", currentAssets: "4000.00", currentLiabilities: "2000.00" },
        goingConcernNote: 2,
        sipaCandidates: [],
        memoria: { status: "APPROVED", approvedOn: "2026-03-10" },
        lastEntryChange: "2026-03-01",
        decisions: { ...emptyAuditDecisions(), opinion: "FAVORABLE", goingConcern: true, booksTranscribed: true, amlNormText: "la norma profesional sintética", place: "Ciudad Sintética" },
        issue: { reportDate: null, issuedHash: null },
        auditor: { fullName: "Auditora Sintética", title: "Contadora Pública", registration: "Mat. sintética", cuit: "27-00000000-0" },
        ...over,
    };
}

describe("E6c · informe del auditor de una entidad sin fines de lucro", () => {
    it("se dirige a la Comisión Directiva, nombra el estado de recursos y gastos y habla de la Entidad", () => {
        const t = blockTexts(computeAuditReport(report()).blocks).join("\n");
        expect(t).toContain("Señores Presidente y miembros de la Comisión Directiva de");
        expect(t).toContain('(en adelante, "la Entidad")');
        expect(t).toContain("el estado de recursos y gastos, el estado de evolución del patrimonio neto y el estado de flujo de efectivo");
        expect(t).toContain("así como sus recursos y gastos, la evolución de su patrimonio neto");
        expect(t).toContain("Responsabilidades de la Comisión Directiva de la Entidad");
        expect(t).toContain("la Memoria de la Comisión Directiva");
        expect(t).toContain("la Entidad incurrió en un déficit de $100,00");
        expect(t).not.toContain("Sociedad");
    });

    it("con el estado combinado nombra un solo estado de evolución del patrimonio neto y de recursos y gastos", () => {
        const t = blockTexts(computeAuditReport(report({ combinedStatement: true })).blocks).join("\n");
        expect(t).toContain("el estado de evolución del patrimonio neto y de recursos y gastos y el estado de flujo de efectivo");
    });

    it("una fundación: Consejo de Administración", () => {
        const t = blockTexts(computeAuditReport(report({ entity: { ...report().entity, legalForm: "FOUNDATION" } })).blocks).join("\n");
        expect(t).toContain("Señores Presidente y miembros del Consejo de Administración de");
        expect(t).toContain("El Consejo de Administración es responsable de la otra información");
    });
});

// ——— Notas ———
function notes(over: Partial<NotesInput> = {}): NotesInput {
    return {
        fiscalYear: { number: 4, startDate: "2026-01-01", endDate: "2026-12-31", entitySize: "SMALL" },
        indices: new Map([["2025-12", D(100)], ["2026-12", D(150)]]),
        groups: new Set(["CASH_BANKS", "FIXED_ASSETS"]),
        totals: { currentAssets: D(1000), currentLiabilities: D(400), equity: D(600), result: D(100) },
        comparativeCoefficient: D("1.5"),
        efeSynthetic: false,
        equityClosing: { capital: ZERO, contributions: ZERO, retained: D(-50) },
        equityMoves: { legalReserve: ZERO, openingModified: ZERO },
        relatedParties: [],
        contributions: [],
        capitalEvents: [],
        texts: [],
        esfl: { incomeTaxExempt: true },
        ...over,
    };
}

describe("E6c · notas de una entidad sin fines de lucro", () => {
    it("sin notas de capital ni de distribución; exención de ganancias; anexos y leyendas de CENCyA 28", () => {
        const r = computeNotes(notes());
        expect(r.notes.map((n) => n.key)).not.toContain("CAPITAL");
        expect(r.notes.map((n) => n.key)).not.toContain("DISTRIBUTION");
        const all = r.notes.map((n) => n.body ?? "").join("\n");
        expect(all).toContain("La Entidad está exenta del impuesto a las ganancias y no registra cargo por ese impuesto.");
        expect(all).toContain("[INFORMACIÓN FALTANTE: norma de la exención y certificado o resolución que la acredita (número y vigencia)]");
        expect(all).not.toContain("método de reconocimiento del impuesto a las ganancias");
        expect(all).toContain("neto de depreciaciones acumuladas (Anexo III)");
        expect(all).toContain("estado de recursos y gastos");
        expect(all).not.toMatch(/Sociedad|estado de resultados|Ajuste de capital/);
    });

    it("una entidad sin fines de lucro no exenta conserva el pedido del método del impuesto", () => {
        const all = computeNotes(notes({ esfl: { incomeTaxExempt: false } })).notes.map((n) => n.body ?? "").join("\n");
        expect(all).toContain("método de reconocimiento (impuesto corriente o diferido)");
    });

    it("leyendas: entidad, recursos y gastos, superávits y asociados", () => {
        expect(esflWording("La Sociedad presenta el estado de resultados; los resultados no asignados y la reunión de socios con los socios."))
            .toBe("La Entidad presenta el estado de recursos y gastos; los superávits no asignados y la Asamblea con los asociados.");
    });
});

// ——— PDF ———
const amt = (current: string) => ({ current, prior: null });
function pdfInput(combined: boolean): StatementsPdfInput {
    const eqRows = [
        { key: "OPENING", label: "Saldos al inicio", subtotal: true, cells: { RETAINED: "-200.00" }, contributions: "0.00", accumulated: "-200.00", total: "-200.00", prior: null },
        { key: "RESULT", label: "Superávit (déficit) del ejercicio", subtotal: false, cells: { RETAINED: "150.00" }, contributions: "0.00", accumulated: "150.00", total: "150.00", prior: null },
        { key: "CLOSING", label: "Saldos al cierre", subtotal: true, cells: { RETAINED: "-50.00" }, contributions: "0.00", accumulated: "-50.00", total: "-50.00", prior: null },
    ];
    return {
        paper: {
            model: "ESFL",
            assets: { current: { rows: [{ group: "CASH_BANKS", term: "CURRENT", label: "Caja y bancos", ref: "Nota 4.1", ...amt("350.00") }], ...amt("350.00"), total: "350.00", priorTotal: null }, nonCurrent: { rows: [], total: "0.00", priorTotal: null }, total: "350.00", priorTotal: null },
            liabilities: { current: { rows: [{ group: "OTHER_PAYABLES", term: "CURRENT", label: "Otras deudas", ref: "Nota 4.2", ...amt("400.00") }], total: "400.00", priorTotal: null }, nonCurrent: { rows: [], total: "0.00", priorTotal: null }, total: "400.00", priorTotal: null },
            equity: { current: "-50.00", prior: null, priorRounding: "0.00" },
            liabilitiesAndEquity: { current: "350.00", prior: null },
            er: [
                { key: "RES_GENERAL", label: "Recursos para fines generales", ref: "Anexo IX", subtotal: false, ...amt("1200.00") },
                { key: "ORD_GENERAL", label: "Gastos para fines generales", ref: "Anexo VIII", subtotal: false, ...amt("-1050.00") },
                { key: "GROSS", label: "Superávit (déficit) bruto", ref: "", subtotal: true, ...amt("150.00") },
                { key: "RESULT", label: "Superávit (déficit) del ejercicio", ref: "", subtotal: true, ...amt("150.00") },
            ],
            result: amt("150.00"),
            compositionNotes: [],
            rfytNote: { number: 5, lines: [], total: "0.00", priorTotal: null, priorBreakdown: true },
            comparative: null, controls: [], issues: [], blocked: false,
        },
        equity: {
            model: "ESFL", combined,
            columns: combined ? [{ key: "RETAINED", label: "Superávits (déficits) no asignados" }] : [{ key: "SPECIFIC_FUNDS", label: "Fondos para fines específicos" }, { key: "RETAINED", label: "Superávits (déficits) no asignados" }],
            rows: combined ? eqRows : eqRows.map((r) => ({ ...r, cells: { ...r.cells, SPECIFIC_FUNDS: "0.00" } })),
            priorBreakdown: true, controls: [], issues: [], blocked: false,
        },
        annexes: {
            model: "ESFL",
            fixedAssets: [],
            annex3: { rows: [{ key: "TOTAL", label: "Gastos por productos consumidos o vendidos o servicios prestados", current: "0.00", prior: null, subtotal: true }], withInventory: false, priorBreakdown: false },
            annex4: { title: "Anexo VIII — Gastos ordinarios", columns: [{ key: "ORDINARY", label: "Gastos ordinarios" }], rows: [{ nature: "SALARIES", label: "Sueldos", cells: { ORDINARY: "1050.00" }, total: "1050.00", prior: null }], totals: { ORDINARY: "1050.00" }, total: "1050.00", priorTotal: null, priorBreakdown: false },
            annex6: { items: [], accounts: [], total: "0.00", priorTotal: null },
            annex9: { title: "Anexo IX — Recursos", columns: [{ key: "GENERAL", label: "Recursos para fines generales" }], rows: [{ accountId: "a", label: "Cuotas sociales", cells: { GENERAL: "1200.00" }, total: "1200.00" }], totals: { GENERAL: "1200.00" }, total: "1200.00", priorTotals: null, priorTotal: null },
            controls: [], issues: [], blocked: false,
        },
        cashFlow: {
            synthetic: false,
            opening: { key: "o", label: "Efectivo al inicio", subtotal: false, ...amt("200.00") },
            change: { key: "c", label: "Aumento neto del efectivo", subtotal: false, ...amt("150.00") },
            closing: { key: "k", label: "Efectivo al cierre", subtotal: false, ...amt("350.00") },
            sections: [], priorBreakdown: true, controls: [], issues: [], blocked: false,
        },
        relatedParties: { persons: [], totals: { receivables: "0.00", priorReceivables: null, payables: "0.00", priorPayables: null }, controls: [], issues: [], blocked: false },
        notes: { model: { code: "MOD-B-01", name: "Notas", version: "1.0", status: "EN REVISIÓN" }, notes: [{ key: "BASES", number: 1, title: "Bases", table: false, body: "Texto.", model: "", edited: false, outdated: false, missing: [] }], issues: [] },
    } as unknown as StatementsPdfInput;
}
const meta: StatementsPdfMeta = {
    entity: {
        name: "ASOCIACIÓN CIVIL SINTÉTICA", cuit: "30-00000000-0", legalFormLabel: "Asociación civil",
        address: "Calle Ficticia 123", locality: "Ciudad de Prueba", province: "Santa Cruz", mainActivity: "Actividades culturales",
        duration: "Indeterminada", statuteRegisteredOn: "2020-01-15", noAmendments: true, lastAmendmentOn: null, lastAmendmentReference: null,
        registryReference: "Resolución sintética", registryCorrelative: null, controlBody: "Inspección sintética",
        entitySizeLabel: "Entidad pequeña (EP)", standard: "Resolución Técnica N° 54 de la FACPCE", adoptionResolution: "Resolución de prueba N° 1/2024",
    },
    fiscalYear: { number: 4, startDate: "2026-01-01", endDate: "2026-12-31" },
    comparative: null,
    officer: { fullName: "Presidenta Sintética", position: "Presidenta", cuit: "27-11111111-1" },
    auditor: { fullName: "Contador Sintético", title: "Contador Público", registration: "Mat. de prueba", cuit: "20-22222222-2" },
    reportDate: null,
    capitalEvents: [],
};

describe("E6c · PDF de los estados de una entidad sin fines de lucro", () => {
    it("estados separados: estado de recursos y gastos, EEPN, Anexos VII, VIII y IX; sin capital", () => {
        const sheets = buildStatementsSheets(pdfInput(false), meta);
        expect(sheets.map((s) => s.key)).toEqual(["cover", "index", "memoria", "entity", "esp", "er", "eepn", "efe", "annex-III", "annex-IV", "annex-IX", "notes", "report"]);
        const by = Object.fromEntries(sheets.map((s) => [s.key, s]));
        expect(by.er.title).toBe("ESTADO DE RECURSOS Y GASTOS");
        expect(by["annex-III"].title).toBe("ANEXO VII — GASTOS POR PRODUCTOS CONSUMIDOS O VENDIDOS O SERVICIOS PRESTADOS");
        expect(by["annex-IV"].title).toBe("ANEXO VIII — GASTOS ORDINARIOS");
        expect(by["annex-IX"].title).toBe("ANEXO IX — RECURSOS");
        expect(by.entity.indexLabel).toBe("Datos de la entidad");
        expect(JSON.stringify(by.entity)).not.toContain("Composición del capital");
        expect(by.esp.legend).toBe("Las notas 1 a 5 y los anexos VII a IX que se acompañan forman parte integrante de estos estados contables.");
    });

    it("estado combinado: una sola hoja de superávits acumulados al inicio, recursos y gastos y saldo al cierre", () => {
        const sheets = buildStatementsSheets(pdfInput(true), meta);
        expect(sheets.map((s) => s.key)).not.toContain("eepn");
        const er = sheets.find((s) => s.key === "er")!;
        expect(er.title).toBe("ESTADO DE EVOLUCIÓN DEL PATRIMONIO NETO Y DE RECURSOS Y GASTOS");
        const table = er.blocks[0];
        expect(table.kind === "table" && table.rows.map((r) => [r.cells[0], r.cells[2]])).toEqual([
            ["Superávits (déficits) acumulados al inicio del ejercicio", "(200,00)"],
            ["Recursos para fines generales", "1.200,00"],
            ["Gastos para fines generales", "(1.050,00)"],
            ["Superávit (déficit) bruto", "150,00"],
            ["Superávit (déficit) del ejercicio", "150,00"],
            ["Superávits (déficits) acumulados al cierre del ejercicio", "(50,00)"],
        ]);
    });

    it("el PDF se dibuja con las dos presentaciones", async () => {
        for (const combined of [false, true]) {
            const bytes = await statementsPdf(pdfInput(combined), meta);
            expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
        }
    });

    it("referencias: bienes de uso es el Anexo III e intangibles el V", () => {
        const x = pdfInput(false);
        const withFa = { ...x, annexes: { ...x.annexes, fixedAssets: [{ annex: "I" }, { annex: "II" }] } } as unknown as StatementsPdfInput;
        expect(documentRefs(withFa).annexRange).toBe("III a IX");
    });
});

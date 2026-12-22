import { describe, it, expect } from "vitest";
import { writeFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { extractText, getDocumentProxy } from "unpdf";
import {
    DRAFT_WATERMARK, buildStatementsSheets, capitalComposition, pdfAmount, renderStatementsPdf, statementsPdf,
    type StatementsPdfInput, type StatementsPdfMeta,
} from "@/lib/eecc/statements-pdf";
import { computeMemoria, emptyMemoriaTexts } from "@/lib/eecc/memoria";
import { computeAuditReport, emptyAuditDecisions } from "@/lib/eecc/audit-report";

// Datos sintéticos: ninguna cifra ni nombre corresponde a un cliente real.
const row = (label: string, current: string, prior: string | null, ref = "") => ({ key: label, label, ref, current, prior, subtotal: false });
const sec = (rows: ReturnType<typeof row>[], total: string, priorTotal: string | null) => ({ rows, total, priorTotal });
const efeRow = (label: string, current: string, prior: string | null, subtotal = false) => ({ key: label, label, subtotal, current, prior });

function input(over: { prior?: boolean; persons?: boolean; investments?: boolean } = {}): StatementsPdfInput {
    const prior = over.prior ?? true;
    const p = (v: string) => (prior ? v : null);
    return {
        paper: {
            assets: { current: sec([row("Caja y bancos", "1500000.00", p("900000.00"), "Nota 4.1"), row("Créditos por ventas", "-250.50", p("0.00"), "Nota 4.2")], "1499749.50", p("900000.00")), nonCurrent: sec([row("Bienes de uso", "800000.00", p("850000.00"), "Anexo I")], "800000.00", p("850000.00")), total: "2299749.50", priorTotal: p("1750000.00") },
            liabilities: { current: sec([row("Deudas fiscales", "300000.00", p("200000.00"), "Nota 4.3")], "300000.00", p("200000.00")), nonCurrent: sec([], "0.00", p("0.00")), total: "300000.00", priorTotal: p("200000.00") },
            equity: { current: "1999749.50", prior: p("1550000.00"), priorRounding: "0.00" },
            liabilitiesAndEquity: { current: "2299749.50", prior: p("1750000.00") },
            er: [{ ...row("Ingresos por servicios", "5000000.00", p("3000000.00"), "Nota 4.4") }, { ...row("Resultado del ejercicio", "449749.50", p("300000.00")), subtotal: true }],
            result: { current: "449749.50", prior: p("300000.00") },
            compositionNotes: [{ number: "4.1", title: "Caja y bancos", lines: [{ label: "Banco sintético c/c", current: "1500000.00", prior: p("900000.00") }], total: "1500000.00", priorTotal: p("900000.00") }],
            rfytNote: { number: 5, lines: [{ label: "RECPAM", current: "-12000.00", prior: p("-8000.00") }], total: "-12000.00", priorTotal: p("-8000.00"), priorBreakdown: true },
            comparative: prior ? { source: "APP", endDate: "2025-12-31", coefficient: "1.250000" } : null,
            controls: [], issues: [], blocked: false,
        },
        equity: {
            columns: [{ key: "CAPITAL", label: "Capital suscripto" }, { key: "RETAINED", label: "Resultados no asignados" }],
            rows: [
                { key: "OPENING", label: "Saldos al inicio", subtotal: true, cells: { CAPITAL: "1000000.00", RETAINED: "550000.00" }, contributions: "1000000.00", accumulated: "550000.00", total: "1550000.00", prior: p("1250000.00") },
                { key: "RESULT", label: "Resultado del ejercicio", subtotal: false, cells: { CAPITAL: "0.00", RETAINED: "449749.50" }, contributions: "0.00", accumulated: "449749.50", total: "449749.50", prior: p("300000.00") },
                { key: "CLOSING", label: "Saldos al cierre", subtotal: true, cells: { CAPITAL: "1000000.00", RETAINED: "999749.50" }, contributions: "1000000.00", accumulated: "999749.50", total: "1999749.50", prior: p("1550000.00") },
            ],
            priorBreakdown: true, controls: [], issues: [], blocked: false,
        },
        annexes: {
            fixedAssets: [{ annex: "I", title: "Anexo I — Bienes de uso", rows: [{ category: "Rodados", figures: { costStart: "1000000.00", additions: "0.00", disposals: "0.00", costEnd: "1000000.00", accumStart: "150000.00", accumDisposals: "0.00", depreciation: "50000.00", accumEnd: "200000.00", netEnd: "800000.00", netStart: "850000.00" } }], total: { costStart: "1000000.00", additions: "0.00", disposals: "0.00", costEnd: "1000000.00", accumStart: "150000.00", accumDisposals: "0.00", depreciation: "50000.00", accumEnd: "200000.00", netEnd: "800000.00", netStart: "850000.00" } }],
            annex3: { rows: [{ label: "Costo de los servicios prestados", current: "2000000.00", prior: p("1200000.00"), subtotal: true }] },
            annex4: { columns: [{ key: "COST", label: "Costo de servicios" }, { key: "ADMIN", label: "Gastos de administración" }], rows: [{ nature: "SALARIES", label: "Sueldos y cargas sociales", cells: { COST: "1500000.00", ADMIN: "500000.00" }, total: "2000000.00", prior: p("1000000.00") }], totals: { COST: "1500000.00", ADMIN: "500000.00" }, total: "2000000.00", priorTotal: p("1000000.00"), priorBreakdown: true },
            annex6: over.investments
                ? { items: [{ kindLabel: "Plazo fijo", description: "Banco sintético", currency: "ARS", quantity: "1", unitPrice: "100000", exchangeRate: null, value: "100000.00" }], accounts: [], total: "100000.00", priorTotal: p("0.00") }
                : { items: [], accounts: [], total: "0.00", priorTotal: null },
            controls: [], issues: [], blocked: false,
        },
        cashFlow: {
            synthetic: false,
            opening: efeRow("Efectivo al inicio del ejercicio", "900000.00", p("700000.00")),
            change: efeRow("Aumento neto del efectivo", "600000.00", p("200000.00")),
            closing: efeRow("Efectivo al cierre del ejercicio", "1500000.00", p("900000.00")),
            sections: [{ activity: "OPERATING", label: "Actividades operativas", rows: [efeRow("Cobros por servicios", "4800000.00", p("2900000.00"))], total: efeRow("Flujo neto de las actividades operativas", "600000.00", p("200000.00"), true) }],
            priorBreakdown: true, controls: [], issues: [], blocked: false,
        },
        relatedParties: over.persons
            ? { persons: [{ fullName: "Socia Sintética Uno", cuit: "27-00000000-0", accounts: [{ side: "PAYABLE", name: "Préstamo de socios", groupLabel: "Otras deudas", current: "50000.00", prior: p("0.00") }], transactions: [{ label: "Préstamo recibido", amount: "50000.00" }] }], totals: { receivables: "0.00", priorReceivables: p("0.00"), payables: "50000.00", priorPayables: p("0.00") }, controls: [], issues: [], blocked: false }
            : { persons: [], totals: { receivables: "0.00", priorReceivables: null, payables: "0.00", priorPayables: null }, controls: [], issues: [], blocked: false },
        notes: {
            model: { code: "MOD-B-01", name: "Notas generales", version: "1.0", status: "EN REVISIÓN" },
            notes: [
                { key: "BASES", number: 1, title: "Bases de preparación", table: false, body: "Los estados contables se prepararon en moneda homogénea.\nSegundo párrafo con [INFORMACIÓN FALTANTE: dato de prueba].", model: "", edited: false, outdated: false, missing: ["dato de prueba"] },
                { key: "COMPOSITION", number: 4, title: "Composición de los principales rubros", table: true, body: null, model: null, edited: false, outdated: false, missing: [] },
                { key: "RFYT", number: 5, title: "Resultados financieros", table: true, body: null, model: null, edited: false, outdated: false, missing: [] },
                { key: "SUBSEQUENT", number: 6, title: "Hechos posteriores", table: false, body: "No existen hechos posteriores al cierre.", model: "", edited: false, outdated: false, missing: [] },
            ],
            issues: [],
        },
    } as unknown as StatementsPdfInput;
}

function meta(over: Partial<StatementsPdfMeta> = {}): StatementsPdfMeta {
    return {
        entity: {
            name: "EMPRESA SINTÉTICA S.A.S.", cuit: "30-00000000-0", legalFormLabel: "Sociedad por acciones simplificada",
            address: "Calle Ficticia 123", locality: "Ciudad de Prueba", province: "Santa Cruz", mainActivity: "Servicios de prueba",
            duration: "99 años", statuteRegisteredOn: "2024-01-15", noAmendments: true, lastAmendmentOn: null, lastAmendmentReference: null,
            registryReference: "Tomo X, Folio Y", registryCorrelative: null, controlBody: "Registro de prueba",
            entitySizeLabel: "Entidad pequeña (EP)", standard: "Resolución Técnica N° 54 de la FACPCE", adoptionResolution: "Resolución de prueba N° 1/2024",
        },
        fiscalYear: { number: 2, startDate: "2026-01-01", endDate: "2026-12-31" },
        comparative: { number: 1, startDate: "2025-01-01", endDate: "2025-12-31" },
        officer: { fullName: "Administradora Sintética", position: "Administradora titular", cuit: "27-11111111-1" },
        auditor: { fullName: "Contador Sintético", title: "Contador Público", registration: "Mat. de prueba T° 1 F° 1", cuit: "20-22222222-2" },
        reportDate: null,
        capitalEvents: [
            { kind: "SUBSCRIPTION", date: "2024-01-15", shareClass: "Ordinarias", quantity: "1000000", nominalValue: "1", subscribedAmount: "1000000", paidInAmount: "250000" },
            { kind: "PAYMENT", date: "2025-01-15", shareClass: "Ordinarias", quantity: "0", nominalValue: "1", subscribedAmount: "0", paidInAmount: "750000" },
            { kind: "INCREASE", date: "2027-02-01", shareClass: "Ordinarias", quantity: "5", nominalValue: "1", subscribedAmount: "5", paidInAmount: "5" },
        ],
        ...over,
    };
}

describe("formato de importes", () => {
    it("es-AR, negativos entre paréntesis, cero como guion y sin dato vacío", () => {
        expect([pdfAmount("1234567.8"), pdfAmount("-250.5"), pdfAmount("0"), pdfAmount(null), pdfAmount("999")]).toEqual(["1.234.567,80", "(250,50)", "-", "", "999,00"]);
    });
});

describe("composición del capital", () => {
    it("suma suscripción e integraciones hasta el cierre e ignora lo posterior", () => {
        expect(capitalComposition(meta().capitalEvents, "2026-12-31")).toEqual([
            { shareClass: "Ordinarias", quantity: "1000000", nominalValue: "1.0000", subscribed: "1000000.00", paidIn: "1000000.00" },
        ]);
    });
    it("las reducciones restan", () => {
        const ev = [...meta().capitalEvents, { kind: "REDUCTION", date: "2026-06-01", shareClass: "Ordinarias", quantity: "100000", nominalValue: "1", subscribedAmount: "100000", paidInAmount: "100000" }];
        expect(capitalComposition(ev, "2026-12-31")[0]).toMatchObject({ quantity: "900000", subscribed: "900000.00", paidIn: "900000.00" });
    });
});

describe("hojas del PDF (orden del estudio, sección 8.1)", () => {
    it("orden, orientación, pies y leyenda", () => {
        const sheets = buildStatementsSheets(input({ persons: true, investments: true }), meta());
        expect(sheets.map((s) => s.key)).toEqual(["cover", "index", "memoria", "entity", "esp", "er", "eepn", "efe", "annex-I", "annex-III", "annex-IV", "annex-V", "annex-VI", "notes", "report"]);
        const by = Object.fromEntries(sheets.map((s) => [s.key, s]));
        expect(sheets.filter((s) => s.landscape).map((s) => s.key)).toEqual(["eepn", "annex-I", "annex-IV"]);
        expect(by.cover.footer).toBe("NONE");
        expect(by.memoria.footer).toBe("ADMIN_END");
        expect(by.report.footer).toBe("AUDITOR_END");
        expect(sheets.filter((s) => !["cover", "memoria", "report"].includes(s.key)).every((s) => s.footer === "EECC")).toBe(true);
        expect(by.esp.legend).toBe("Las notas 1 a 6 y los anexos I a VI que se acompañan forman parte integrante de estos estados contables.");
        expect(sheets.filter((s) => s.legend).map((s) => s.key)).toEqual(["esp", "er", "eepn", "efe"]);
    });
    it("sin comparativo: una sola columna de importes", () => {
        const sheets = buildStatementsSheets(input({ prior: false }), meta({ comparative: null }));
        const esp = sheets.find((s) => s.key === "esp")!.blocks[0];
        expect(esp.kind === "table" && esp.columns.map((c) => c.header)).toEqual(["", "Ref.", "31/12/2026 $"]);
        expect(sheets.find((s) => s.key === "esp")!.subtitle).toBe("Al 31/12/2026");
    });
    it("lo que falta no se inventa: queda marcado como INFORMACIÓN FALTANTE", () => {
        const m = meta({
            officer: null, auditor: null, capitalEvents: [],
            entity: { ...meta().entity, address: null, locality: null, province: null, mainActivity: null, standard: null, adoptionResolution: null, noAmendments: false },
        });
        const text = JSON.stringify(buildStatementsSheets(input(), m));
        for (const what of ["domicilio legal", "actividad principal", "jurisdicción del Consejo Profesional", "fecha de la última modificación del estatuto", "movimientos del capital", "borrador de la Memoria", "informe del auditor"]) {
            expect(text).toContain(`[INFORMACIÓN FALTANTE: ${what}`);
        }
    });
});

describe("PDF", () => {
    it("A4 en BORRADOR, apaisadas donde corresponde, índice con hojas y sin restricciones", async () => {
        const bytes = await statementsPdf(input({ persons: true }), meta());
        if (process.env.PDF_SAMPLE_OUT) writeFileSync(process.env.PDF_SAMPLE_OUT, bytes);
        const doc = await PDFDocument.load(bytes);
        expect(doc.isEncrypted).toBe(false);
        const sizes = doc.getPages().map((p) => (p.getWidth() > p.getHeight() ? "L" : "P"));
        expect(sizes[0]).toBe("P");
        expect(sizes.filter((x) => x === "L").length).toBeGreaterThanOrEqual(3);

        const pdf = await getDocumentProxy(new Uint8Array(bytes));
        const pages = (await extractText(pdf, { mergePages: false })).text as string[];
        expect(pages.every((t) => t.includes("BORRADOR"))).toBe(true);
        expect(pages[0]).not.toContain("Firmado a los efectos");
        expect(pages[0]).not.toContain("Denominación de la entidad: ");
        expect(pages[1]).toContain("ÍNDICE");
        // Cada hoja con pie EECC: administración y auditor, con la fecha del informe pendiente.
        const esp = pages.findIndex((t) => t.includes("ESTADO DE SITUACIÓN PATRIMONIAL"));
        expect(esp).toBeGreaterThan(1);
        expect(pages[esp]).toContain("Denominación de la entidad: EMPRESA SINTÉTICA S.A.S.");
        expect(pages[esp]).toContain("Administradora Sintética");
        expect(pages[esp]).toContain("Contador Sintético");
        expect(pages[esp].replace(/\s+/g, " ")).toContain("Firmado a los efectos de su identificación con mi informe de fecha [INFORMACIÓN FALTANTE: fecha del informe]");
        expect(pages[esp]).toContain("1.499.749,50");
        expect(pages[esp]).toContain("(250,50)");
        // El índice apunta a la hoja real del estado.
        expect(pages[1]).toMatch(new RegExp(`Estado de situación patrimonial\\s+${esp + 1}(\\s|$)`));
        expect(DRAFT_WATERMARK).toBe("BORRADOR – NO APTO PARA PRESENTACIÓN");
    });

    it("la fecha del informe, cuando existe, es la misma en todas las hojas con firma", async () => {
        const m = meta({ reportDate: "2027-03-15" });
        const bytes = await renderStatementsPdf(buildStatementsSheets(input(), m), m, { draft: false });
        const pdf = await getDocumentProxy(new Uint8Array(bytes));
        const pages = ((await extractText(pdf, { mergePages: false })).text as string[]).map((t) => t.replace(/\s+/g, " "));
        const signed = pages.filter((t) => t.includes("Firmado a los efectos"));
        expect(signed.length).toBeGreaterThan(5);
        expect(signed.every((t) => t.includes("con mi informe de fecha 15/03/2027"))).toBe(true);
        expect(pages.some((t) => t.includes("BORRADOR"))).toBe(false);
    });

    it("notas largas siguen en hojas nuevas con el encabezado de continuación", async () => {
        const x = input();
        const long = Array.from({ length: 120 }, (_, i) => `Párrafo sintético número ${i + 1} con texto suficiente para ocupar un renglón completo de la hoja.`).join("\n");
        x.notes.notes[3] = { ...x.notes.notes[3], body: long };
        const bytes = await statementsPdf(x, meta());
        const pdf = await getDocumentProxy(new Uint8Array(bytes));
        const pages = (await extractText(pdf, { mergePages: false })).text as string[];
        expect(pages.some((t) => t.includes("NOTAS A LOS ESTADOS CONTABLES (continuación)"))).toBe(true);
        expect(pages.some((t) => t.includes("Párrafo sintético número 120"))).toBe(true);
    });
});

describe("hoja de la Memoria (E5b)", () => {
    it("usa el borrador de la Memoria con la firma de la administración al final; sin él, queda como faltante", () => {
        const empty = buildStatementsSheets(input(), meta()).find((x) => x.key === "memoria")!;
        expect(empty.blocks[0]).toMatchObject({ text: expect.stringContaining("[INFORMACIÓN FALTANTE: borrador de la Memoria") });
        const memo = computeMemoria({
            entity: { name: "SOCIEDAD SINTÉTICA SRL", legalForm: "SRL", mainActivity: "servicios" },
            fiscalYear: { number: 3, startDate: "2025-01-01", endDate: "2025-12-31" }, comparative: null,
            figures: { currentAssets: "1", nonCurrentAssets: "0", assets: "1", currentLiabilities: "0", nonCurrentLiabilities: "0", liabilities: "0", equity: "1", prior: null },
            er: [], expenses: [], equityClose: { capital: "1", capitalAdj: "0", legalReserve: "0", otherReserves: "0", retained: "0" }, retainedOpening: "0",
            documents: { lastNote: 9, annexRange: "I a IV", synthetic: false }, goingConcernNote: 2, contributionsNote: null,
            facts: [], subsequent: [], pendingCapitalization: [], texts: emptyMemoriaTexts(), approval: { approvedOn: null, approvedHash: null },
        });
        const s = buildStatementsSheets({ ...input(), memoria: memo }, meta()).find((x) => x.key === "memoria")!;
        expect(s).toMatchObject({ footer: "ADMIN_END", subtitle: "Ejercicio económico N° 3, iniciado el 01/01/2025 y finalizado el 31/12/2025" });
        expect(s.blocks).toBe(memo.blocks);
    });
});

describe("hoja del informe del auditor (E5c)", () => {
    it("usa el informe con la firma del auditor al final; sin él, queda como faltante", () => {
        const empty = buildStatementsSheets(input(), meta()).find((x) => x.key === "report")!;
        expect(empty.blocks[0]).toMatchObject({ text: expect.stringContaining("[INFORMACIÓN FALTANTE: informe del auditor") });
        const report = computeAuditReport({
            entity: { name: "SOCIEDAD SINTÉTICA SRL", legalForm: "SRL", cuit: "30-00000000-0", address: null, locality: null, province: null },
            fiscalYear: { startDate: "2025-01-01", endDate: "2025-12-31" }, norms: { standard: null, council: null },
            documents: { lastNote: 9, annexRange: "I a IV" }, figures: { result: "1", equity: "1", currentAssets: "1", currentLiabilities: "0" },
            goingConcernNote: 2, sipaCandidates: [], memoria: { status: "DRAFT", approvedOn: null }, lastEntryChange: null,
            decisions: emptyAuditDecisions(), issue: { reportDate: null, issuedHash: null }, auditor: null,
        });
        const s = buildStatementsSheets({ ...input(), auditReport: report }, meta()).find((x) => x.key === "report")!;
        expect(s.footer).toBe("AUDITOR_END");
        expect(s.blocks).toBe(report.blocks);
    });
});

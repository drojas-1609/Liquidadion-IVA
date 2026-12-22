import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import * as XLSX from "xlsx";
import { createFiscalYear, saveOpening } from "@/lib/accounting/fiscal-years";
import { saveJournalEntry } from "@/lib/accounting/journal-service";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { classifyEntry, confirmComparative, deleteComparative, importComparativePdf, loadStatements, saveComparativeLines, saveNoteText } from "@/lib/eecc/statements-service";
import { statementsWorkbook } from "@/lib/eecc/statements-export";
import type { ComparativeReading } from "@/lib/eecc/comparative-pdf";
import { approveMemoria, saveMemoria, todayAr, unapproveMemoria } from "@/lib/eecc/memoria-service";
import { issueAuditReport, revokeAuditReportDate, saveAuditReport } from "@/lib/eecc/audit-report-service";
import { loadPdfMeta } from "@/lib/eecc/statements-service";
import { assertNotIssued, issueStatements, issuedPdf, markReviewed, revokeIssue, savePreCloseItem } from "@/lib/eecc/issuance-service";

/**
 * EECC · etapas E4a (estados básicos y comparativo) y E4b (evolución del
 * patrimonio neto y anexos) contra un PostgreSQL 17 LOCAL
 * Y DESCARTABLE, con datos SINTÉTICOS e índices ficticios de 1994/1995 (no se
 * cruzan con la serie real ni con las otras pruebas del EECC).
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_stmt_a", ORG_B = "org_stmt_b", CLIENT_A = "cli_stmt_a", CLIENT_B = "cli_stmt_b";
const PROFILE = "00000000-0000-4000-8000-0000000000e6";
const IMPORT = "imp_stmt_sintetico";
const MONTHS: [string, string][] = [["1994-10", "90"], ["1994-11", "95"], ["1994-12", "100"], ["1995-01", "105"], ["1995-02", "110"], ["1995-03", "120"]];
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };
const D = (v: string | number) => new Prisma.Decimal(v);
const ol = (accountCode: string, debit: string, credit: string) => ({ accountCode, debit: D(debit), credit: D(credit), cuit: null, name: null });
const PLAN = [
    { code: "1.01.01.01", name: "Caja", esp: "CASH_BANKS", term: "CURRENT", monetary: true },
    { code: "3.01.01.01", name: "Capital social", esp: "EQ_CAPITAL" },
    { code: "2.01.01.01", name: "Dividendos a pagar", esp: "OTHER_PAYABLES", term: "CURRENT", monetary: true },
    { code: "3.03.01.01", name: "Resultados no asignados", esp: "EQ_RETAINED" },
    { code: "4.01.01.01", name: "Ventas", esp: "RESULT", er: "SALES" },
    { code: "4.09.01.01", name: "RECPAM", esp: "RESULT", er: "FIN_HOLDING" },
];
// Cifras sintéticas del EECC anterior «leídas del PDF».
const READING = (): ComparativeReading => ({
    endDate: "1994-12-31",
    lines: [
        { statement: "ESP", kind: "ITEM", group: "CASH_BANKS", term: "CURRENT", label: "Caja y bancos", amount: D("800"), page: 6 },
        { statement: "ESP", kind: "ITEM", group: "TAX_PAYABLES", term: "CURRENT", label: "Deudas fiscales", amount: D("100"), page: 6 },
        { statement: "ESP", kind: "TOTAL", total: "ASSETS", label: "TOTAL DEL ACTIVO", amount: D("800"), page: 6 },
        { statement: "ESP", kind: "EQUITY", label: "PATRIMONIO NETO", amount: D("700"), page: 6 },
        { statement: "ER", kind: "ITEM", line: "SALES", label: "Ingresos por servicios", amount: D("300"), page: 7 },
        { statement: "ER", kind: "ITEM", line: "ADMIN", label: "Gastos de administración", amount: D("-100"), page: 7 },
    ],
    unread: [{ statement: "ER", label: "Donaciones recibidas", amount: D("5"), page: 7, term: null, side: null }],
    issues: [],
});
const SHA = "c".repeat(64);

describe.skipIf(!raw)("EECC E4a · estados básicos en PostgreSQL", () => {
    let db: PrismaClient;
    let fyId = "";
    async function cleanup() {
        for (const org of [ORG_A, ORG_B]) {
            await db.journalEntry.deleteMany({ where: { organizationId: org } });
            await db.client.deleteMany({ where: { organizationId: org } });
            await db.auditLog.deleteMany({ where: { organizationId: org } });
            await db.studioAuditor.deleteMany({ where: { organizationId: org } });
            await db.organization.deleteMany({ where: { id: org } });
        }
        await db.facpceIndex.deleteMany({ where: { importId: IMPORT } });
        await db.facpceIndexImport.deleteMany({ where: { id: IMPORT } });
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "stmt.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA STMT A" }, { id: ORG_B, name: "ORG SINTETICA STMT B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO STMT", cuit: "20700000118", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000126", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        for (const a of PLAN) {
            await db.chartAccount.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, code: a.code, name: a.name, imputable: true, eeccEspGroup: a.esp, eeccTermClass: a.term ?? null, eeccMonetary: a.monetary ?? null, eeccErGroup: a.er ?? null } });
        }
        await db.facpceIndexImport.create({ data: { id: IMPORT, trigger: "SCHEDULED", status: "OK", added: MONTHS.length } });
        await db.facpceIndex.createMany({ data: MONTHS.map(([month, value]) => ({ month, value: D(value), importId: IMPORT })) });
        fyId = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Ejercicio sintético 1995", startDate: "1995-01-01", endDate: "1995-03-31" }))).id;
        await db.fiscalYear.update({ where: { id: fyId }, data: { number: 2 } });
        const opening = [ol("1.01.01.01", "1000", "0"), ol("3.01.01.01", "0", "1000")];
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "HISTORIC", opening));
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "ADJUSTED", opening));
        const caja = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, code: "1.01.01.01" }, select: { id: true } });
        const ventas = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, code: "4.01.01.01" }, select: { id: true } });
        await db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
            kind: "BANK_STATEMENT", date: "1995-02-10", description: "venta sintética",
            lines: [{ accountId: caja.id, debit: D(500), credit: D(0), memo: "" }, { accountId: ventas.id, debit: D(0), credit: D(500), memo: "" }],
        }, { periodId: null, sourceKey: null }));
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("arma los estados desde el libro ajustado y pide el comparativo y el AXI", async () => {
        const v = await db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        expect(v.comparative.mode).toBe("PDF");
        expect(v.comparative.priorEndDate).toBe("1994-12-31");
        expect(v.paper.assets.total).toBe("1500.00");
        expect(v.paper.equity.current).toBe("1500.00");
        expect(v.paper.result.current).toBe("500.00");
        expect(v.paper.controls.filter((c) => c.code === "X1").every((c) => c.ok)).toBe(true);
        expect(v.paper.issues.filter((i) => i.level === "BLOCK").map((i) => i.code)).toEqual(expect.arrayContaining(["AXI_NOT_POSTED", "NO_COMPARATIVE"]));
    });

    it("guarda lo leído del PDF como borrador; con renglones pendientes no se confirma", async () => {
        const r = await db.$transaction((tx) => importComparativePdf(tx, scopeA, fyId, { name: "eecc-1994-sintetico.pdf", sha256: SHA, reading: READING() }));
        expect(r.ok).toBe(true);
        const v = await db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        expect(v.comparative.record?.status).toBe("DRAFT");
        expect(v.comparative.record?.lines).toHaveLength(7);
        expect(v.comparative.record?.checks.map((c) => c.code)).toEqual(["UNASSIGNED"]);
        expect(v.paper.issues.map((i) => i.code)).toContain("COMPARATIVE_DRAFT");
        await expect(db.$transaction((tx) => confirmComparative(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        // Una lectura con errores no graba nada.
        const bad = await db.$transaction((tx) => importComparativePdf(tx, scopeA, fyId, { name: "x.pdf", sha256: SHA, reading: { endDate: null, lines: [], unread: [], issues: [{ level: "ERROR", code: "NO_ESP_PAGE", message: "x" }] } }));
        expect(bad.ok).toBe(false);
        expect((await db.eeccComparative.findFirstOrThrow({ where: { fiscalYearId: fyId } })).sourceName).toBe("eecc-1994-sintetico.pdf");
    });

    it("el contador revisa, descarta lo que no va y confirma; el comparativo se reexpresa", async () => {
        const v0 = await db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        await expect(db.$transaction((tx) => saveComparativeLines(tx, scopeA, fyId, { lines: [{ statement: "ESP", kind: "ITEM", group: "NOPE", term: "CURRENT", label: "x", amount: "1" }] }))).rejects.toBeInstanceOf(ValidationError);
        const lines = v0.comparative.record!.lines.map((l) => (l.kind === "UNASSIGNED" ? { ...l, kind: "IGNORED" as const } : l));
        const saved = await db.$transaction((tx) => saveComparativeLines(tx, scopeA, fyId, { lines }));
        expect(saved.checks).toEqual([]);
        await db.$transaction((tx) => confirmComparative(tx, scopeA, fyId));
        const v = await db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        expect(v.comparative.record?.status).toBe("CONFIRMED");
        // Coeficiente: índice 1995-03 (120) ÷ 1994-12 (100) = 1,2.
        expect(v.paper.comparative).toEqual({ source: "PDF", endDate: "1994-12-31", coefficient: "1.200000" });
        expect(v.paper.assets.priorTotal).toBe("960.00");
        expect(v.paper.liabilities.priorTotal).toBe("120.00");
        expect(v.paper.equity.prior).toBe("840.00");
        expect(v.paper.result.prior).toBe("240.00");
        expect(v.paper.issues.map((i) => i.code)).not.toContain("NO_COMPARATIVE");
        expect(v.paper.controls.every((c) => c.ok)).toBe(true);
    });

    it("el Excel trae los estados, notas y controles, con importes como número", async () => {
        const v = await db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        const wb = XLSX.read(statementsWorkbook(v.paper, { equity: v.equity, annexes: v.annexes, cashFlow: v.cashFlow, relatedParties: v.relatedParties }, { client: "CLIENTE SINTETICO STMT", fiscalYear: v.fiscalYear.name, number: 2, startDate: v.fiscalYear.startDate, endDate: v.fiscalYear.endDate }), { type: "buffer" });
        expect(wb.SheetNames).toEqual(["Situación patrimonial", "Resultados", "Evolución del PN", "Flujo de efectivo", "Anexos", "Notas", "Controles"]);
        const esp = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets["Situación patrimonial"], { header: 1 });
        expect(esp.find((r) => r[0] === "TOTAL DEL ACTIVO")?.slice(2)).toEqual([1500, 960]);
    });

    it("EEPN: los dividendos en efectivo esperan la clasificación del contador; X4 contra el ESP", async () => {
        const rna = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, code: "3.03.01.01" }, select: { id: true } });
        const div = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, code: "2.01.01.01" }, select: { id: true } });
        const entry = await db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
            kind: "BANK_STATEMENT", date: "1995-03-15", description: "dividendos sintéticos",
            lines: [{ accountId: rna.id, debit: D(30), credit: D(0), memo: "" }, { accountId: div.id, debit: D(0), credit: D(30), memo: "" }],
        }, { periodId: null, sourceKey: null }));
        const v0 = await db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        expect(v0.equity.issues.map((i) => i.code)).toEqual(["EEPN_PENDING"]);
        expect(v0.equity.classified.map((c) => [c.entryId, c.amount, c.choice])).toEqual([[entry.id, "-30.00", null]]);
        expect(v0.equity.controls.filter((c) => c.code === "X4").every((c) => c.ok)).toBe(true);
        expect(v0.equity.rows.at(-1)?.total).toBe(v0.paper.equity.current);
        expect(v0.paper.equity.current).toBe("1470.00");
        expect(v0.equity.rows.find((r) => r.key === "CLOSING")?.prior).toBe("840.00");

        await expect(db.$transaction((tx) => classifyEntry(tx, scopeA, fyId, { entryId: entry.id, category: "NOPE" }))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => classifyEntry(tx, scopeB, fyId, { entryId: entry.id, category: "DIVIDENDS_CASH" }))).rejects.toBeInstanceOf(NotFoundError);
        await db.$transaction((tx) => classifyEntry(tx, scopeA, fyId, { entryId: entry.id, category: "DIVIDENDS_CASH" }));
        const v = await db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        expect(v.equity.issues).toEqual([]);
        expect(v.equity.rows.find((r) => r.key === "DIVIDENDS_CASH")?.cells.RETAINED).toBe("-30.00");
        expect(v.annexes.controls.filter((c) => c.code === "X7").every((c) => c.ok)).toBe(true);
        const wb = XLSX.read(statementsWorkbook(v.paper, { equity: v.equity, annexes: v.annexes, cashFlow: v.cashFlow, relatedParties: v.relatedParties }, { client: "CLIENTE SINTETICO STMT", fiscalYear: v.fiscalYear.name, number: 2, startDate: v.fiscalYear.startDate, endDate: v.fiscalYear.endDate }), { type: "buffer" });
        const eepn = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets["Evolución del PN"], { header: 1 });
        expect(eepn.find((r) => r[0] === "Saldos al cierre del ejercicio")?.slice(-2)).toEqual([1470, 840]);
        const audit = await db.auditLog.findFirstOrThrow({ where: { organizationId: ORG_A, action: "eecc.entry_class" }, select: { targetId: true, metadata: true } });
        expect(audit).toEqual({ targetId: entry.id, metadata: { purpose: "EEPN", category: "DIVIDENDS_CASH" } });
    });

    it("notas: modelo con cifras del ejercicio; el contador ajusta y restaura el texto (auditado)", async () => {
        const v0 = await db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        expect(v0.notes.notes.slice(0, 5).map((n) => n.key)).toEqual(["BASES", "GOING_CONCERN", "CRITERIA", "COMPOSITION", "RFYT"]);
        const sub0 = v0.notes.notes.find((n) => n.key === "SUBSEQUENT")!;
        expect(sub0.edited).toBe(false);
        expect(v0.notes.issues.map((i) => i.code)).toContain("NOTES_MISSING");
        await expect(db.$transaction((tx) => saveNoteText(tx, scopeA, fyId, { noteKey: "COMPOSITION", body: "x" }))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => saveNoteText(tx, scopeA, fyId, { noteKey: "SUBSEQUENT", body: "  " }))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => saveNoteText(tx, scopeB, fyId, { noteKey: "SUBSEQUENT", body: "x" }))).rejects.toBeInstanceOf(NotFoundError);
        await db.$transaction((tx) => saveNoteText(tx, scopeA, fyId, { noteKey: "SUBSEQUENT", body: "No existen hechos posteriores al cierre." }));
        const v1 = await db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        const sub1 = v1.notes.notes.find((n) => n.key === "SUBSEQUENT")!;
        expect(sub1).toMatchObject({ body: "No existen hechos posteriores al cierre.", edited: true, outdated: false, missing: [] });
        const wb = XLSX.read(statementsWorkbook(v1.paper, { equity: v1.equity, annexes: v1.annexes, cashFlow: v1.cashFlow, relatedParties: v1.relatedParties, notes: v1.notes }, { client: "CLIENTE SINTETICO STMT", fiscalYear: v1.fiscalYear.name, number: 2, startDate: v1.fiscalYear.startDate, endDate: v1.fiscalYear.endDate }), { type: "buffer" });
        const notas = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets["Notas"], { header: 1 }).map((r) => r[0]);
        expect(notas).toContain("NOTA 1 — BASES DE PREPARACIÓN DE LOS ESTADOS CONTABLES");
        expect(notas).toContain("No existen hechos posteriores al cierre.");
        expect(notas.indexOf("NOTA 3 — CRITERIOS DE MEDICIÓN")).toBeLessThan(notas.indexOf("NOTA 4 — COMPOSICIÓN DE LOS PRINCIPALES RUBROS"));
        await db.$transaction((tx) => saveNoteText(tx, scopeA, fyId, { noteKey: "SUBSEQUENT", body: null }));
        const v2 = await db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        expect(v2.notes.notes.find((n) => n.key === "SUBSEQUENT")!.edited).toBe(false);
        const audits = await db.auditLog.findMany({ where: { organizationId: ORG_A, action: "eecc.note_text" }, select: { metadata: true }, orderBy: { createdAt: "asc" } });
        expect(audits.map((a) => a.metadata)).toEqual([{ noteKey: "SUBSEQUENT", restored: false }, { noteKey: "SUBSEQUENT", restored: true }]);
    });

    it("Memoria: borrador con faltantes; la administración completa, aprueba con fecha real y un cambio la deja sin efecto", async () => {
        const load = () => db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        const m0 = (await load()).memoria;
        expect(m0.status).toBe("DRAFT");
        expect(m0.missing).toEqual(expect.arrayContaining([expect.stringContaining("perspectivas"), "lugar de la Memoria", expect.stringContaining("actividad principal")]));
        expect(m0.blocks[0]).toMatchObject({ kind: "paragraph", text: "Señores Socios de CLIENTE SINTETICO STMT:" });
        // Con faltantes no se aprueba; tampoco antes del cierre ni con fecha futura.
        await expect(db.$transaction((tx) => approveMemoria(tx, scopeA, fyId, { approvedOn: "1995-04-10" }, m0))).rejects.toBeInstanceOf(ConflictError);
        await expect(db.$transaction((tx) => approveMemoria(tx, scopeA, fyId, { approvedOn: "1995-03-31" }, m0))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => approveMemoria(tx, scopeA, fyId, { approvedOn: "2999-01-01" }, m0))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => saveMemoria(tx, scopeA, fyId, { outlook: "x".repeat(4001) }))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => saveMemoria(tx, scopeB, fyId, { outlook: "x" }))).rejects.toBeInstanceOf(NotFoundError);
        await db.clientCorporate.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, legalForm: "SRL", mainActivity: "la prestación de servicios sintéticos" } });
        await db.$transaction((tx) => saveMemoria(tx, scopeA, fyId, { outlook: "Sostener el nivel de actividad.", resultProposal: "Mantener el saldo en resultados no asignados.", place: "Ciudad Sintética" }));
        const m1 = (await load()).memoria;
        expect(m1.missing).toEqual([]);
        await db.$transaction((tx) => approveMemoria(tx, scopeA, fyId, { approvedOn: "1995-04-10" }, m1));
        const m2 = (await load()).memoria;
        expect(m2).toMatchObject({ status: "APPROVED", approvedOn: "1995-04-10" });
        expect(m2.blocks.at(-1)).toMatchObject({ text: "Ciudad Sintética, 10 de abril de 1995." });
        // Editar un texto deja la aprobación sin efecto (la huella ya no coincide).
        await db.$transaction((tx) => saveMemoria(tx, scopeA, fyId, { closingText: "Agradecemos al personal." }));
        const m3 = (await load()).memoria;
        expect(m3.status).toBe("OUTDATED");
        expect(m3.blocks.at(-1)!).toMatchObject({ text: expect.stringContaining("[INFORMACIÓN FALTANTE: fecha de aprobación") });
        await db.$transaction((tx) => unapproveMemoria(tx, scopeA, fyId));
        expect((await load()).memoria.status).toBe("DRAFT");
        await expect(db.$transaction((tx) => unapproveMemoria(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        const audits = await db.auditLog.findMany({ where: { organizationId: ORG_A, action: { startsWith: "eecc.memoria" } }, select: { action: true, metadata: true }, orderBy: { createdAt: "asc" } });
        expect(audits.map((a) => a.action)).toEqual(["eecc.memoria_save", "eecc.memoria_approve", "eecc.memoria_save", "eecc.memoria_approve"]);
        expect(audits[1].metadata).toEqual({ approvedOn: "1995-04-10", revoked: false });
        expect(audits[3].metadata).toEqual({ approvedOn: null, revoked: true });
    });

    it("informe del auditor: SIPA desde el libro, decisiones del auditor, fecha validada y propagada a las firmas", async () => {
        const load = () => db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        const ss = await db.chartAccount.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, code: "2.03.01.01", name: "Aportes y contribuciones SS a pagar", imputable: true, eeccEspGroup: "PAYROLL_PAYABLES", eeccTermClass: "CURRENT", eeccMonetary: true } });
        const caja = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, code: "1.01.01.01" }, select: { id: true } });
        for (const [date, amount] of [["1995-02-15", "200"], ["1995-03-15", "300"]] as const) {
            await db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
                kind: "BANK_STATEMENT", date, description: "cargas sociales sintéticas",
                lines: [{ accountId: caja.id, debit: D(amount), credit: D(0), memo: "" }, { accountId: ss.id, debit: D(0), credit: D(amount), memo: "" }],
            }, { periodId: null, sourceKey: null }));
        }
        const r0 = (await load()).auditReport;
        expect(r0.candidates).toEqual([expect.objectContaining({ id: ss.id, balance: "-500.00", closeMonthCredits: "300.00" })]);
        expect(r0.status).toBe("DRAFT");
        expect(r0.missing).toEqual(expect.arrayContaining(["tipo de opinión (la decide el auditor)", "auditor asignado al ejercicio", expect.stringContaining("aprobación de la Memoria")]));
        // Sólo cuentas candidatas; el exigible no supera el total; otra organización no escribe.
        await expect(db.$transaction((tx) => saveAuditReport(tx, scopeA, fyId, { sipaAccountIds: [caja.id] }, r0))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => saveAuditReport(tx, scopeA, fyId, { sipaAccountIds: [ss.id], sipaExigible: "600" }, r0))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => saveAuditReport(tx, scopeB, fyId, { opinion: "FAVORABLE" }, r0))).rejects.toBeInstanceOf(NotFoundError);
        // Datos que faltaban: jurisdicción, domicilio, auditor y Memoria aprobada.
        await db.clientCorporate.update({ where: { clientId: CLIENT_A }, data: { jurisdiction: "SANTA_CRUZ", legalAddress: "Calle Sintética 1", legalLocality: "Ciudad Sintética", legalProvince: "Santa Cruz" } });
        const aud = await db.studioAuditor.create({ data: { organizationId: ORG_A, fullName: "Auditora Sintética", title: "Contadora Pública", registration: "Mat. sintética", cuit: "27-70000013-6" } });
        await db.fiscalYear.update({ where: { id: fyId }, data: { auditorId: aud.id } });
        const m = (await load()).memoria;
        await db.$transaction((tx) => approveMemoria(tx, scopeA, fyId, { approvedOn: "1995-04-10" }, m));
        await db.$transaction((tx) => saveAuditReport(tx, scopeA, fyId, { opinion: "FAVORABLE", booksTranscribed: true, sipaAccountIds: [ss.id], amlNormText: "la norma profesional sintética", place: "Ciudad Sintética" }, r0));
        const r1 = (await load()).auditReport;
        expect(r1.missing).toEqual([]);
        expect(r1.sipa).toMatchObject({ total: "500.00", exigible: "200.00", notDue: "300.00" });
        // La fecha no puede ser anterior al último asiento modificado (hoy) ni futura.
        const today = todayAr();
        expect(r1.minDate).toBe(today);
        await expect(db.$transaction((tx) => issueAuditReport(tx, scopeA, fyId, { reportDate: "1995-04-20" }, r1))).rejects.toBeInstanceOf(ValidationError);
        await db.$transaction((tx) => issueAuditReport(tx, scopeA, fyId, { reportDate: today }, r1));
        const v2 = await load();
        expect(v2.auditReport).toMatchObject({ status: "ISSUED", reportDate: today });
        const meta = await db.$transaction((tx) => loadPdfMeta(tx, scopeA, v2));
        expect(meta.reportDate).toBe(today);
        // Cambiar una decisión deja la fecha sin efecto y las firmas vuelven a «faltante».
        await db.$transaction((tx) => saveAuditReport(tx, scopeA, fyId, { otherMattersText: "Otra cuestión sintética." }, v2.auditReport));
        const v3 = await load();
        expect(v3.auditReport.status).toBe("OUTDATED");
        expect((await db.$transaction((tx) => loadPdfMeta(tx, scopeA, v3))).reportDate).toBeNull();
        await db.$transaction((tx) => revokeAuditReportDate(tx, scopeA, fyId));
        await expect(db.$transaction((tx) => revokeAuditReportDate(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        const audits = await db.auditLog.findMany({ where: { organizationId: ORG_A, action: { startsWith: "eecc.audit_report" } }, select: { action: true, metadata: true }, orderBy: { createdAt: "asc" } });
        expect(audits.map((a) => a.action)).toEqual(["eecc.audit_report_save", "eecc.audit_report_date", "eecc.audit_report_save", "eecc.audit_report_date"]);
        expect(audits[1].metadata).toEqual({ reportDate: today, opinion: "FAVORABLE", revoked: false });
        expect(audits[3].metadata).toEqual({ reportDate: null, opinion: null, revoked: true });
    });

    it("otra organización no ve el ejercicio; con el ejercicio anterior en la app no se usa el PDF", async () => {
        await expect(db.$transaction((tx) => loadStatements(tx, { organizationId: ORG_B, clientId: CLIENT_B }, fyId))).rejects.toBeInstanceOf(NotFoundError);
        await expect(db.$transaction((tx) => deleteComparative(tx, scopeB, fyId))).rejects.toBeInstanceOf(NotFoundError);
        const priorId = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Ejercicio sintético 1994", startDate: "1994-10-01", endDate: "1994-12-31" }))).id;
        const opening = [ol("1.01.01.01", "800", "0"), ol("3.01.01.01", "0", "800")];
        await db.$transaction((tx) => saveOpening(tx, scopeA, priorId, "HISTORIC", opening));
        await db.$transaction((tx) => saveOpening(tx, scopeA, priorId, "ADJUSTED", opening));
        const v = await db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        expect(v.comparative.mode).toBe("APP");
        expect(v.paper.comparative?.source).toBe("APP");
        expect(v.paper.assets.priorTotal).toBe("960.00");
        // El ejercicio anterior no tiene el AXI registrado: lo informa.
        expect(v.paper.issues.map((i) => i.code)).toContain("PRIOR_BLOCKED");
        await expect(db.$transaction((tx) => importComparativePdf(tx, scopeA, fyId, { name: "x.pdf", sha256: SHA, reading: READING() }))).rejects.toBeInstanceOf(ConflictError);
        const audits = await db.auditLog.findMany({ where: { organizationId: ORG_A, action: { startsWith: "eecc.comparative_" } }, select: { action: true, metadata: true }, orderBy: { createdAt: "asc" } });
        expect(audits.map((a) => a.action)).toEqual(["eecc.comparative_import", "eecc.comparative_save", "eecc.comparative_confirm"]);
        expect(audits[0].metadata).toEqual({ lines: 7 });
    });

    it("E5d: checklist, revisión bloqueada por faltantes, emisión versionada que bloquea el ejercicio, copia a Drive y anulación con motivo", async () => {
        const load = () => db.$transaction((tx) => loadStatements(tx, scopeA, fyId));
        const v0 = await load();
        const row = (v: typeof v0, c: string) => v.issuance.preClose.rows.find((r) => r.code === c)!;
        // Propuesta automática: índice del mes de cierre cargado. C13 queda pendiente: el ejercicio
        // anterior está en la app (de ahí sale el comparativo) y no está emitido; el PDF ya no cuenta.
        expect(row(v0, "C12")).toMatchObject({ state: "DONE", source: "AUTO" });
        expect(row(v0, "C13")).toMatchObject({ state: null, source: null, pending: true });
        expect(v0.issuance.status).toBe("DRAFT");
        expect(v0.issuance.canReview).toBe(false);
        expect(v0.issuance.blockers.review.some((b) => b.startsWith("Estados básicos:"))).toBe(true);
        await expect(db.$transaction((tx) => savePreCloseItem(tx, scopeA, fyId, { code: "C2", state: "NA" }))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => savePreCloseItem(tx, scopeB, fyId, { code: "C2", state: "DONE" }))).rejects.toBeInstanceOf(NotFoundError);
        await db.$transaction((tx) => savePreCloseItem(tx, scopeA, fyId, { code: "C3", state: "NA", justification: "Sin bienes de cambio (sintético)." }));
        await db.$transaction((tx) => savePreCloseItem(tx, scopeA, fyId, { code: "C12", state: "NOT_DONE" }));
        const v1 = await load();
        expect(row(v1, "C3")).toMatchObject({ state: "NA", source: "MANUAL", pending: false });
        expect(row(v1, "C12")).toMatchObject({ state: "NOT_DONE", source: "MANUAL", pending: true });
        // La última evidencia del pre-cierre también fija la fecha mínima del informe (X15).
        expect(v1.auditReport.minDate).toBe(todayAr());
        await db.$transaction((tx) => savePreCloseItem(tx, scopeA, fyId, { code: "C12", state: null }));
        expect(row(await load(), "C12").source).toBe("AUTO");
        await expect(db.$transaction(async (tx) => markReviewed(tx, scopeA, fyId, (await loadStatements(tx, scopeA, fyId)).issuance))).rejects.toBeInstanceOf(ConflictError);

        // Sin el estado APROBADO no se emite.
        const v2 = await load();
        const papers = { paper: v2.paper, equity: v2.equity, annexes: v2.annexes, cashFlow: v2.cashFlow, relatedParties: v2.relatedParties, notes: v2.notes };
        const snap = { papers, memoria: v2.memoria, auditReport: v2.auditReport, meta: { sintetico: true } };
        const pdf1 = new TextEncoder().encode("%PDF-1.4 sintetico v1");
        await expect(db.$transaction((tx) => issueStatements(tx, scopeA, fyId, v2.issuance, snap, pdf1))).rejects.toBeInstanceOf(ConflictError);
        // Con los requisitos dados por cumplidos, la emisión guarda la versión, marca el ejercicio y encola la copia.
        const ready = { ...v2.issuance, canIssue: true };
        expect(await db.$transaction((tx) => issueStatements(tx, scopeA, fyId, ready, snap, pdf1))).toMatchObject({ ok: true, version: 1 });
        expect((await db.fiscalYear.findUniqueOrThrow({ where: { id: fyId } })).eeccIssuedAt).not.toBeNull();
        const backup = await db.documentBackup.findFirst({ where: { organizationId: ORG_A, source: "eecc-emision" } });
        expect(backup).toMatchObject({ category: "CONTABILIDAD", fileName: expect.stringContaining(".pdf") });
        const v3 = await load();
        expect(v3.editable).toBe(false);
        expect(v3.fiscalYear.issued).toBe(true);
        expect(v3.issuance).toMatchObject({ status: "ISSUED", issuedOutdated: false });
        expect(Buffer.from((await db.$transaction((tx) => issuedPdf(tx, scopeA, fyId, null)))!.bytes).toString()).toBe("%PDF-1.4 sintetico v1");
        // El ejercicio emitido no admite asientos ni cambios en sus papeles, aunque el cierre contable siga abierto.
        const caja = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, code: "1.01.01.01" }, select: { id: true } });
        const ventas = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, code: "4.01.01.01" }, select: { id: true } });
        await expect(db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
            kind: "BANK_STATEMENT", date: "1995-03-20", description: "posterior a la emisión",
            lines: [{ accountId: caja.id, debit: D(1), credit: D(0), memo: "" }, { accountId: ventas.id, debit: D(0), credit: D(1), memo: "" }],
        }, { periodId: null, sourceKey: null }))).rejects.toBeInstanceOf(ConflictError);
        await expect(db.$transaction((tx) => assertNotIssued(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        await expect(db.$transaction((tx) => savePreCloseItem(tx, scopeA, fyId, { code: "C2", state: "DONE" }))).rejects.toBeInstanceOf(ConflictError);
        await expect(db.$transaction((tx) => issueStatements(tx, scopeA, fyId, ready, snap, pdf1))).rejects.toBeInstanceOf(ConflictError);
        expect((await db.fiscalYear.findUniqueOrThrow({ where: { id: fyId } })).status).toBe("OPEN");

        // Anular exige motivo; el PDF queda guardado y la siguiente emisión es otra versión.
        await expect(db.$transaction((tx) => revokeIssue(tx, scopeA, fyId, "no"))).rejects.toBeInstanceOf(ValidationError);
        await db.$transaction((tx) => revokeIssue(tx, scopeA, fyId, "Corrección sintética de la nota 3"));
        await expect(db.$transaction((tx) => revokeIssue(tx, scopeA, fyId, "otra vez sin emisión"))).rejects.toBeInstanceOf(ConflictError);
        expect((await db.fiscalYear.findUniqueOrThrow({ where: { id: fyId } })).eeccIssuedAt).toBeNull();
        const pdf2 = new TextEncoder().encode("%PDF-1.4 sintetico v2");
        expect(await db.$transaction(async (tx) => issueStatements(tx, scopeA, fyId, { ...(await loadStatements(tx, scopeA, fyId)).issuance, canIssue: true }, snap, pdf2))).toMatchObject({ version: 2 });
        expect(await db.$transaction((tx) => issuedPdf(tx, scopeA, fyId, 1))).toMatchObject({ version: 1, revoked: true });
        expect(await db.$transaction((tx) => issuedPdf(tx, scopeB, fyId, 1))).toBeNull();
        const v4 = await load();
        expect(v4.issuance.issues.map((i) => [i.version, i.active, i.revokeReason])).toEqual([[2, true, null], [1, false, "Corrección sintética de la nota 3"]]);
        await db.$transaction((tx) => revokeIssue(tx, scopeA, fyId, "Fin de la prueba sintética"));
        const audits = await db.auditLog.findMany({ where: { organizationId: ORG_A, action: "eecc.issue" }, select: { metadata: true }, orderBy: { createdAt: "asc" } });
        expect(audits.map((a) => [(a.metadata as { version: number }).version, (a.metadata as { revoked: boolean }).revoked])).toEqual([[1, false], [1, true], [2, false], [2, true]]);
    });
});

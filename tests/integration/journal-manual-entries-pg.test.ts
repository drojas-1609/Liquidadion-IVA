import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { closeFiscalYear, createFiscalYear, saveOpening } from "@/lib/accounting/fiscal-years";
import { createManualEntry, saveJournalEntry, updateJournalEntry } from "@/lib/accounting/journal-service";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { deliverReopenNotice, reopenFiscalYear } from "@/lib/accounting/fiscal-year-reopen";
import { saveFiscalYearEecc } from "@/lib/eecc/service";

/**
 * Libro diario: asientos manuales, corrección de asientos y bloqueo del
 * ejercicio cerrado, contra un PostgreSQL 17 LOCAL Y DESCARTABLE con datos
 * SINTÉTICOS (ejercicios de 1993/1994).
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_manual_a", ORG_B = "org_manual_b", CLIENT_A = "cli_manual_a", CLIENT_B = "cli_manual_b";
const PROFILE = "00000000-0000-4000-8000-0000000000e7";
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };
const D = (v: string | number) => new Prisma.Decimal(v);

describe.skipIf(!raw)("Libro diario · asientos manuales, ejercicio cerrado y reapertura en PostgreSQL", () => {
    let db: PrismaClient;
    let caja = "", rna = "", deuda = "", fy1 = "";
    const lines = (a: string, b: string, amount: string) => [
        { accountId: a, debit: amount, credit: "", memo: "", counterpartyId: null },
        { accountId: b, debit: "", credit: amount, memo: "", counterpartyId: null },
    ];
    async function cleanup() {
        for (const org of [ORG_A, ORG_B]) {
            await db.journalEntry.deleteMany({ where: { organizationId: org } });
            await db.client.deleteMany({ where: { organizationId: org } });
            await db.studioAuditor.deleteMany({ where: { organizationId: org } });
            await db.auditLog.deleteMany({ where: { organizationId: org } });
            await db.organization.deleteMany({ where: { id: org } });
        }
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "manual.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA MANUAL A" }, { id: ORG_B, name: "ORG SINTETICA MANUAL B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO MANUAL", cuit: "20700000134", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000142", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        const mk = (code: string, name: string) => db.chartAccount.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, code, name, imputable: true }, select: { id: true } });
        caja = (await mk("1.01.01.01", "Caja")).id;
        deuda = (await mk("2.01.01.01", "Dividendos a pagar")).id;
        rna = (await mk("3.03.01.01", "Resultados no asignados")).id;
        await mk("3.01.01.01", "Capital social");
        fy1 = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Ejercicio sintético 1993", startDate: "1993-01-01", endDate: "1993-12-31" }))).id;
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("registra un asiento manual que cuadra y rechaza los que no", async () => {
        const r = await db.$transaction((tx) => createManualEntry(tx, scopeA, { date: "1993-05-10", description: "Dividendos aprobados por la reunión de socios", lines: lines(rna, deuda, "1500,50") }));
        const e = await db.journalEntry.findUniqueOrThrow({ where: { id: r.id }, select: { kind: true, ledger: true, fiscalYearId: true, lines: { select: { debit: true, credit: true }, orderBy: { position: "asc" } } } });
        expect(e).toMatchObject({ kind: "MANUAL", ledger: "HISTORIC", fiscalYearId: fy1 });
        expect(e.lines.map((l) => [l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([["1500.50", "0.00"], ["0.00", "1500.50"]]);
        const bad = [
            { date: "1993-05-10", description: "no cuadra", lines: [...lines(rna, deuda, "10").slice(0, 1), { accountId: deuda, debit: "", credit: "9", memo: "", counterpartyId: null }] },
            { date: "1993-05-10", description: "dos lados", lines: [{ accountId: caja, debit: "5", credit: "5", memo: "", counterpartyId: null }, ...lines(rna, deuda, "1")] },
            { date: "1993-05-10", description: "", lines: lines(rna, deuda, "1") },
            { date: "1993-02-30", description: "fecha", lines: lines(rna, deuda, "1") },
        ];
        for (const b of bad) await expect(db.$transaction((tx) => createManualEntry(tx, scopeA, b))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => createManualEntry(tx, scopeA, { date: "1993-05-10", description: "x", lines: [{ accountId: caja, debit: "1", credit: "", memo: "", counterpartyId: "ficha_de_otro" }, { accountId: rna, debit: "", credit: "1", memo: "", counterpartyId: null }] }))).rejects.toBeInstanceOf(ValidationError);
    });

    it("corrige un asiento conservando el número; otra organización no lo ve", async () => {
        const auto = await db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
            kind: "BANK_STATEMENT", date: "1993-06-01", description: "pago sintético",
            lines: [{ accountId: deuda, debit: D(100), credit: D(0), memo: "" }, { accountId: caja, debit: D(0), credit: D(100), memo: "" }],
        }, { periodId: null, sourceKey: "SINTETICO:1" }));
        const r = await db.$transaction((tx) => updateJournalEntry(tx, scopeA, auto.id, { date: "1993-06-02", description: "pago sintético corregido", lines: lines(deuda, caja, "120") }));
        expect(r.number).toBe(auto.number);
        const e = await db.journalEntry.findUniqueOrThrow({ where: { id: auto.id }, select: { kind: true, sourceKey: true, description: true, date: true } });
        expect(e).toMatchObject({ kind: "BANK_STATEMENT", sourceKey: "SINTETICO:1", description: "pago sintético corregido" });
        expect(e.date.toISOString().slice(0, 10)).toBe("1993-06-02");
        await expect(db.$transaction((tx) => updateJournalEntry(tx, scopeB, auto.id, { date: "1993-06-02", description: "x", lines: lines(deuda, caja, "1") }))).rejects.toBeInstanceOf(NotFoundError);
        const audits = await db.auditLog.findMany({ where: { organizationId: ORG_A, action: { in: ["journal.entry_manual", "journal.entry_update"] } }, select: { action: true, metadata: true }, orderBy: { createdAt: "asc" } });
        expect(audits).toEqual([
            { action: "journal.entry_manual", metadata: { number: 1, lines: 2 } },
            { action: "journal.entry_update", metadata: { kind: "BANK_STATEMENT", number: auto.number, lines: 2 } },
        ]);
    });

    it("el ejercicio se cierra sólo con el siguiente abierto, y cerrado no admite asientos ni cambios", async () => {
        await expect(db.$transaction((tx) => closeFiscalYear(tx, scopeA, fy1))).rejects.toBeInstanceOf(ConflictError);
        const fy2 = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Ejercicio sintético 1994", startDate: "1994-01-01", endDate: "1994-12-31" }))).id;
        await expect(db.$transaction((tx) => closeFiscalYear(tx, scopeB, fy1))).rejects.toBeInstanceOf(NotFoundError);
        await db.$transaction((tx) => closeFiscalYear(tx, scopeA, fy1));
        expect((await db.fiscalYear.findUniqueOrThrow({ where: { id: fy1 }, select: { status: true } })).status).toBe("CLOSED");
        await expect(db.$transaction((tx) => closeFiscalYear(tx, scopeA, fy1))).rejects.toBeInstanceOf(ConflictError);

        const manual = await db.journalEntry.findFirstOrThrow({ where: { organizationId: ORG_A, kind: "MANUAL" }, select: { id: true } });
        await expect(db.$transaction((tx) => createManualEntry(tx, scopeA, { date: "1993-12-31", description: "tarde", lines: lines(rna, deuda, "1") }))).rejects.toBeInstanceOf(ConflictError);
        await expect(db.$transaction((tx) => updateJournalEntry(tx, scopeA, manual.id, { date: "1993-05-10", description: "cambio", lines: lines(rna, deuda, "2") }))).rejects.toBeInstanceOf(ConflictError);
        await expect(db.$transaction((tx) => saveJournalEntry(tx, scopeA, { kind: "BANK_STATEMENT", date: "1993-07-01", description: "automático tarde", lines: [{ accountId: caja, debit: D(1), credit: D(0), memo: "" }, { accountId: rna, debit: D(0), credit: D(1), memo: "" }] }, { periodId: null, sourceKey: null }))).rejects.toBeInstanceOf(ConflictError);

        // El ejercicio siguiente sigue abierto; un asiento no puede pasar de él a fechas cerradas.
        const next = await db.$transaction((tx) => createManualEntry(tx, scopeA, { date: "1994-02-01", description: "nuevo", lines: lines(rna, deuda, "3") }));
        expect((await db.journalEntry.findUniqueOrThrow({ where: { id: next.id }, select: { fiscalYearId: true } })).fiscalYearId).toBe(fy2);
        await expect(db.$transaction((tx) => updateJournalEntry(tx, scopeA, next.id, { date: "1993-12-31", description: "nuevo", lines: lines(rna, deuda, "3") }))).rejects.toBeInstanceOf(ConflictError);

        // Los asientos de los papeles del EECC se corrigen en su papel.
        await db.$transaction((tx) => saveOpening(tx, scopeA, fy2, "HISTORIC", [
            { accountCode: "1.01.01.01", debit: D(10), credit: D(0), cuit: null, name: null },
            { accountCode: "3.01.01.01", debit: D(0), credit: D(10), cuit: null, name: null },
        ]));
        const opening = await db.journalEntry.findFirstOrThrow({ where: { organizationId: ORG_A, kind: "OPENING" }, select: { id: true } });
        await expect(db.$transaction((tx) => updateJournalEntry(tx, scopeA, opening.id, { date: "1994-01-01", description: "x", lines: lines(caja, rna, "10") }))).rejects.toBeInstanceOf(ConflictError);
        const close = await db.auditLog.findFirstOrThrow({ where: { organizationId: ORG_A, action: "fiscal_year.close" }, select: { targetId: true, metadata: true } });
        expect(close).toEqual({ targetId: fy1, metadata: { endDate: "1993-12-31", nextFiscalYearId: fy2 } });
    });

    it("la línea del asiento manual guarda la ficha del cliente", async () => {
        const ficha = await db.clientCounterparty.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, docType: 80, docNumber: "20700000150", name: "PROVEEDOR SINTETICO" }, select: { id: true } });
        const r = await db.$transaction((tx) => createManualEntry(tx, scopeA, { date: "1994-03-01", description: "con ficha", lines: [
            { accountId: deuda, debit: "5", credit: "", memo: "", counterpartyId: ficha.id },
            { accountId: caja, debit: "", credit: "5", memo: "", counterpartyId: null },
        ] }));
        const ls = await db.journalLine.findMany({ where: { entryId: r.id }, select: { counterpartyId: true }, orderBy: { position: "asc" } });
        expect(ls.map((l) => l.counterpartyId)).toEqual([ficha.id, null]);
    });

    it("reabrir exige firmante con correo y motivo; avisa, deja el ejercicio abierto y admite reintentos", async () => {
        const reason = { reason: "falta registrar una factura de diciembre" };
        await expect(db.$transaction((tx) => reopenFiscalYear(tx, scopeA, fy1, reason))).rejects.toThrow(/asigná el contador firmante/);
        const auditor = await db.studioAuditor.create({ data: { organizationId: ORG_A, fullName: "CONTADORA SINTETICA", title: "Contadora Pública", registration: "Mat. sintética", cuit: "27-70000013-6" }, select: { id: true } });
        const other = await db.studioAuditor.create({ data: { organizationId: ORG_B, fullName: "OTRO ESTUDIO", title: "CP", registration: "x", cuit: "27-70000014-4", email: "otro@example.test" }, select: { id: true } });
        await expect(db.$transaction((tx) => saveFiscalYearEecc(tx, scopeA, fy1, { auditorId: other.id }))).rejects.toBeInstanceOf(ValidationError);
        await db.$transaction((tx) => saveFiscalYearEecc(tx, scopeA, fy1, { auditorId: auditor.id }));
        await expect(db.$transaction((tx) => reopenFiscalYear(tx, scopeA, fy1, reason))).rejects.toThrow(/cargá el correo/);
        await db.studioAuditor.update({ where: { id: auditor.id }, data: { email: "firmante@example.test" } });
        await expect(db.$transaction((tx) => reopenFiscalYear(tx, scopeA, fy1, { reason: "corto" }))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => reopenFiscalYear(tx, scopeB, fy1, reason))).rejects.toBeInstanceOf(NotFoundError);

        const r = await db.$transaction((tx) => reopenFiscalYear(tx, scopeA, fy1, reason));
        expect((await db.fiscalYear.findUniqueOrThrow({ where: { id: fy1 }, select: { status: true } })).status).toBe("OPEN");
        await expect(db.$transaction((tx) => reopenFiscalYear(tx, scopeA, fy1, reason))).rejects.toThrow(/no está cerrado/);

        const sent: { to: string; subject: string; text: string }[] = [];
        expect(await deliverReopenNotice(db, scopeA, r.reopeningId, async (n) => { sent.push(n); return "FAILED"; })).toBe("FAILED");
        expect(await deliverReopenNotice(db, scopeA, r.reopeningId, async (n) => { sent.push(n); return "SENT"; })).toBe("SENT");
        await expect(deliverReopenNotice(db, scopeA, r.reopeningId, async () => "SENT")).rejects.toBeInstanceOf(ConflictError);
        expect(sent).toHaveLength(2);
        expect(sent[1].to).toBe("firmante@example.test");
        expect(sent[1].text).toContain("falta registrar una factura de diciembre");
        const row = await db.fiscalYearReopening.findUniqueOrThrow({ where: { id: r.reopeningId }, select: { noticeStatus: true, noticeAttempts: true, noticeSentAt: true, auditorId: true } });
        expect(row).toMatchObject({ noticeStatus: "SENT", noticeAttempts: 2, auditorId: auditor.id });
        expect(row.noticeSentAt).not.toBeNull();

        // Reabierto, las fechas vuelven a admitir asientos.
        await db.$transaction((tx) => createManualEntry(tx, scopeA, { date: "1993-12-31", description: "ajuste posterior a la reapertura", lines: lines(rna, deuda, "7") }));

        // La traza no guarda el motivo ni el correo.
        const audits = await db.auditLog.findMany({ where: { organizationId: ORG_A, action: { in: ["fiscal_year.reopen", "fiscal_year.reopen_notice"] } }, select: { action: true, metadata: true }, orderBy: { createdAt: "asc" } });
        expect(audits).toEqual([
            { action: "fiscal_year.reopen", metadata: { endDate: "1993-12-31", reopeningId: r.reopeningId } },
            { action: "fiscal_year.reopen_notice", metadata: { reopeningId: r.reopeningId, status: "FAILED", attempt: 1 } },
            { action: "fiscal_year.reopen_notice", metadata: { reopeningId: r.reopeningId, status: "SENT", attempt: 2 } },
        ]);

        // Con los EECC emitidos no se reabre.
        await db.fiscalYear.update({ where: { id: fy1 }, data: { status: "ISSUED" } });
        await expect(db.$transaction((tx) => reopenFiscalYear(tx, scopeA, fy1, reason))).rejects.toThrow(/ya se emitieron/);
    });
});

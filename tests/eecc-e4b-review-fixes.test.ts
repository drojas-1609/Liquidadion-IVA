import { describe, expect, it, vi } from "vitest";
import { D } from "@/lib/decimal";
import { parseAmountInput } from "@/lib/format";
import { markPriorBlocked, x4Control } from "@/lib/eecc/statements-service";
import { updateJournalEntry } from "@/lib/accounting/journal-service";
import { saveFiscalYearEecc } from "@/lib/eecc/service";
import { ConflictError, ValidationError } from "@/lib/auth/errors";

/** Correcciones de la revisión de la PR #109 (E4b). Datos sintéticos. */

const scope = { organizationId: "org", clientId: "client", profileId: "profile" };
const body = { date: "2026-03-10", description: "Corrección", lines: [
    { accountId: "a1", debit: "100.00", credit: "", memo: "" },
    { accountId: "a2", debit: "", credit: "100.00", memo: "" },
] };

function journalTx(over: { invoicePayments?: number; inactive?: boolean } = {}) {
    return {
        journalEntry: { findFirst: vi.fn().mockResolvedValue({ id: "e1", number: 7, kind: "MANUAL", date: new Date("2026-03-01T00:00:00Z"), ledger: "HISTORIC", fiscalYearId: null }), update: vi.fn() },
        paymentReceipt: { count: vi.fn().mockResolvedValue(0) },
        invoicePayment: { count: vi.fn().mockResolvedValue(over.invoicePayments ?? 0) },
        clientCounterparty: { count: vi.fn().mockResolvedValue(0) },
        fiscalYear: { findFirst: vi.fn().mockResolvedValue(null) },
        chartAccount: { findMany: vi.fn().mockResolvedValue([
            { id: "a1", code: "1", role: null, active: !over.inactive, imputable: true, name: "Caja" },
            { id: "a2", code: "2", role: null, active: true, imputable: true, name: "Ventas" },
        ]) },
        journalLine: { deleteMany: vi.fn(), createMany: vi.fn() },
        auditLog: { create: vi.fn() },
    };
}

describe("asientos corregidos desde el libro diario", () => {
    it("una cuenta inactiva da un error de validación con su motivo (no un 500)", async () => {
        const tx = journalTx({ inactive: true });
        const error = await updateJournalEntry(tx as never, scope, "e1", body).catch((e) => e);
        expect(error).toBeInstanceOf(ValidationError);
        expect(error.message).toMatch(/«Caja» está inactiva o no es imputable/);
        expect(tx.journalLine.deleteMany).not.toHaveBeenCalled();
    });

    it("un asiento con un cobro o pago aplicado a una factura no se edita", async () => {
        const tx = journalTx({ invoicePayments: 1 });
        await expect(updateJournalEntry(tx as never, scope, "e1", body)).rejects.toBeInstanceOf(ConflictError);
        expect(tx.journalLine.deleteMany).not.toHaveBeenCalled();
    });
});

describe("importes tipeados en el editor de asientos", () => {
    it.each([["1.500", 1500], ["1.500,25", 1500.25], ["1500.25", 1500.25], ["1500,5", 1500.5], ["12.345.678", 12345678], ["1.5", 1.5], ["", 0], ["abc", 0]])("«%s» → %d", (input, expected) => {
        expect(parseAmountInput(input as string)).toBe(expected);
    });
});

describe("control X4 del comparativo", () => {
    it("admite el redondeo de la reexpresión imputado al PN anterior, no más", () => {
        expect(x4Control("x", D("1000.02"), D("1000.00"), D("0.02").add(D("0.01"))).ok).toBe(true);
        expect(x4Control("x", D("1000.05"), D("1000.00"), D("0.03")).ok).toBe(false);
        expect(x4Control("x", D("1000.01"), D("1000.00")).ok).toBe(false);
    });

    it("el EEPN o los anexos quedan bloqueados si los del ejercicio anterior lo están", () => {
        const target = { issues: [] as { level: "BLOCK" | "WARN"; code: string; message: string }[], blocked: false };
        markPriorBlocked(target, "Ejercicio 2025", "Los anexos");
        expect(target.blocked).toBe(true);
        expect(target.issues).toEqual([{ level: "BLOCK", code: "PRIOR_BLOCKED", message: expect.stringMatching(/^Los anexos del ejercicio anterior \(Ejercicio 2025\)/) }]);
    });
});

describe("firmante de un ejercicio cerrado", () => {
    const tx = (status: string) => ({
        fiscalYear: { findFirst: vi.fn().mockResolvedValue({ id: "fy", status, auditorId: "firmante" }), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        studioAuditor: { findFirst: vi.fn().mockResolvedValue({ id: "otro" }) },
        auditLog: { create: vi.fn() },
    });
    const raw = (auditorId: string | null) => ({ number: 3, entitySize: null, entitySizeBasis: null, auditorId });

    it("no se puede cambiar mientras el ejercicio está cerrado", async () => {
        const t = tx("CLOSED");
        await expect(saveFiscalYearEecc(t as never, scope, "fy", raw("otro"))).rejects.toBeInstanceOf(ConflictError);
        await expect(saveFiscalYearEecc(t as never, scope, "fy", raw(null))).rejects.toBeInstanceOf(ConflictError);
        expect(t.fiscalYear.updateMany).not.toHaveBeenCalled();
    });

    it("cerrado, se pueden guardar los demás datos con el mismo firmante; abierto, se puede cambiar", async () => {
        const closed = tx("CLOSED");
        await saveFiscalYearEecc(closed as never, scope, "fy", raw("firmante"));
        expect(closed.fiscalYear.updateMany.mock.calls[0][0].where).toMatchObject({ auditorId: "firmante" });
        const open = tx("OPEN");
        await saveFiscalYearEecc(open as never, scope, "fy", raw("otro"));
        expect(open.fiscalYear.updateMany).toHaveBeenCalled();
    });
});

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JOURNAL_KINDS } from "@/lib/accounting/journal";

const MIGRATION = "20261213232431_journal_manual_entries";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("sólo restricciones: amplía la de tipos de asiento y agrega la de estados del ejercicio", () => {
        expect(code).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|RENAME|ALTER COLUMN|ADD COLUMN|CREATE TABLE|ALTER INDEX)\b/i);
        expect([...code.matchAll(/\bDROP\b[^;]*;/gi)].map((m) => m[0])).toEqual([`DROP CONSTRAINT "JournalEntry_kind_check";`]);
        for (const m of code.matchAll(/ALTER TABLE "(\w+)"/g)) expect(["JournalEntry", "FiscalYear"]).toContain(m[1]);
    });
    it("los tipos de asiento coinciden con JOURNAL_KINDS (con MANUAL) y los estados con la especificación", () => {
        const m = code.match(/"JournalEntry_kind_check" CHECK \("kind" IN \(([^)]*)\)\)/);
        expect(m![1].split(",").map((s) => s.trim().replace(/'/g, ""))).toEqual(JOURNAL_KINDS.filter((k) => k !== "AUDIT_ADJUSTMENT" && k !== "CASH_INVOICE")); // CASH_INVOICE llega con main (invoice_payments)
        expect(code).toContain(`"FiscalYear_status_check" CHECK ("status" IN ('OPEN', 'CLOSING', 'CLOSED', 'ISSUED'))`);
    });
});

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JOURNAL_KINDS } from "@/lib/accounting/journal";

const MIGRATION = "20261215143741_journal_kind_manual_cash";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("sólo vuelve a definir la restricción de tipos de asiento", () => {
        expect(code).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|RENAME|ALTER COLUMN|ADD COLUMN|CREATE TABLE|ALTER INDEX)\b/i);
        expect([...code.matchAll(/\bDROP\b[^;]*;/gi)].map((m) => m[0])).toEqual([`DROP CONSTRAINT "JournalEntry_kind_check";`]);
        for (const m of code.matchAll(/ALTER TABLE "(\w+)"/g)) expect(m[1]).toBe("JournalEntry");
    });
    it("la lista coincide con JOURNAL_KINDS: incluye CASH_INVOICE (main) y MANUAL (E4b)", () => {
        const m = code.match(/"JournalEntry_kind_check" CHECK \("kind" IN \(([^)]*)\)\)/);
        const kinds = m![1].split(",").map((s) => s.trim().replace(/'/g, ""));
        expect(kinds).toEqual(JOURNAL_KINDS.filter((k) => k !== "AUDIT_ADJUSTMENT")); // AUDIT_ADJUSTMENT llega en la 79 (E7a)
        expect(kinds).toContain("CASH_INVOICE");
        expect(kinds).toContain("MANUAL");
    });
});

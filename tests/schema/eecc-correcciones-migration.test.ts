import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JOURNAL_KINDS } from "@/lib/accounting/journal";
import { ADJUSTMENT_STATUSES } from "@/lib/eecc/adjustments";

const MIGRATION = "20261220192238_eecc_correcciones";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();
const list = (name: string, col: string) => code.match(new RegExp(`"${name}" CHECK \\("${col}" IN \\(([^)]*)\\)\\)`))![1].split(",").map((s) => s.trim().replace(/'/g, ""));

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("es aditiva: sólo crea EeccAdjustment y redefine el CHECK de clases de asiento", () => {
        expect(code).not.toMatch(/\b((?<!ON )UPDATE|DELETE FROM|TRUNCATE|RENAME|ALTER COLUMN|ALTER INDEX|DROP TABLE|DROP COLUMN)\b/i);
        expect([...code.matchAll(/\bDROP\b[^;]*;/gi)].map((m) => m[0])).toEqual([`DROP CONSTRAINT "JournalEntry_kind_check";`]);
        expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["EeccAdjustment"]);
        expect(code).toContain(`ALTER TABLE "EeccAdjustment" ENABLE ROW LEVEL SECURITY;`);
    });
    it("las listas coinciden con el código: JOURNAL_KINDS (con AUDIT_ADJUSTMENT) y los estados de la corrección", () => {
        expect(list("JournalEntry_kind_check", "kind")).toEqual([...JOURNAL_KINDS]);
        expect(list("EeccAdjustment_status_check", "status")).toEqual([...ADJUSTMENT_STATUSES]);
    });
});

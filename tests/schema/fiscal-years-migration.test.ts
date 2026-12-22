import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261206090000_fiscal_years";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("aditiva: tabla nueva, columnas con valor por defecto o nullable, CHECK ampliado; no borra ni actualiza datos", () => {
        // Sin sentencias de datos (las cláusulas ON DELETE / ON UPDATE de las claves foráneas no cuentan).
        expect(code.replace(/ON (DELETE|UPDATE) (CASCADE|RESTRICT|SET NULL)/g, "")).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|DROP TABLE|DROP COLUMN|ALTER COLUMN|RENAME)\b/i);
        expect([...code.matchAll(/DROP CONSTRAINT "([^"]+)"/g)].map((m) => m[1])).toEqual(["JournalEntry_kind_check"]);
        expect(code).toContain(`ADD COLUMN "ledger" VARCHAR(10) NOT NULL DEFAULT 'HISTORIC'`);
        expect(code).toContain(`ADD COLUMN "fiscalYearId" TEXT;`);
        expect(code).toContain(`'CARD_STATEMENT', 'OPENING'`);
        expect(code).toContain(`ALTER TABLE "FiscalYear" ENABLE ROW LEVEL SECURITY`);
    });
});

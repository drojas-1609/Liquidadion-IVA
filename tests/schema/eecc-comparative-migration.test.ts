import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261213174950_eecc_comparative";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();
// Las acciones referenciales de las FK (ON DELETE / ON UPDATE) no tocan datos existentes.
const ddl = code.replace(/ON (DELETE|UPDATE) (CASCADE|RESTRICT|SET NULL|NO ACTION)/g, "");

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("aditiva: una tabla nueva (sin arrastrar el desvío del índice de IIBB)", () => {
        expect(ddl).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|RENAME|ALTER COLUMN|ADD COLUMN|DROP)\b/i);
        expect(code).not.toMatch(/ALTER INDEX/i);
        for (const m of code.matchAll(/ALTER TABLE "(\w+)"/g)) expect(m[1]).toBe("EeccComparative");
        expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["EeccComparative"]);
    });
    it("RLS sin políticas, control de valores y cascada al cliente y al ejercicio", () => {
        expect(code).toContain(`ALTER TABLE "EeccComparative" ENABLE ROW LEVEL SECURITY;`);
        expect(code).not.toMatch(/CREATE POLICY/i);
        expect(code).toContain(`"EeccComparative_values_check" CHECK`);
        expect(code).toMatch(/"source" IN \('PDF','MANUAL'\) AND "status" IN \('DRAFT','CONFIRMED'\)/);
        expect(code).toMatch(/FOREIGN KEY \("clientId", "organizationId"\) REFERENCES "Client"\("id", "organizationId"\) ON DELETE CASCADE/);
        expect(code).toMatch(/FOREIGN KEY \("fiscalYearId", "organizationId"\) REFERENCES "FiscalYear"\("id", "organizationId"\) ON DELETE CASCADE/);
        expect(code).toContain(`CREATE UNIQUE INDEX "EeccComparative_fiscalYearId_key"`);
    });
});

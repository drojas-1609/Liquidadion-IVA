import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261213230806_eecc_entry_class";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();
// Las acciones referenciales de las FK (ON DELETE / ON UPDATE) no tocan datos existentes.
const ddl = code.replace(/ON (DELETE|UPDATE) (CASCADE|RESTRICT|SET NULL|NO ACTION)/g, "");

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("aditiva: una tabla nueva (sin arrastrar el desvío del índice de IIBB)", () => {
        expect(ddl).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|RENAME|ALTER COLUMN|ADD COLUMN|DROP)\b/i);
        expect(code).not.toMatch(/ALTER INDEX/i);
        for (const m of code.matchAll(/ALTER TABLE "(\w+)"/g)) expect(m[1]).toBe("EeccEntryClass");
        expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["EeccEntryClass"]);
    });
    it("RLS sin políticas, control de valores y cascada al cliente, al ejercicio y al asiento", () => {
        expect(code).toContain(`ALTER TABLE "EeccEntryClass" ENABLE ROW LEVEL SECURITY;`);
        expect(code).not.toMatch(/CREATE POLICY/i);
        expect(code).toContain(`"EeccEntryClass_values_check" CHECK`);
        expect(code).toMatch(/"purpose" IN \('EEPN','EFE'\) AND "category" ~ '\^\[A-Z\]\[A-Z_\]\{1,39\}\$'/);
        expect(code).toMatch(/FOREIGN KEY \("clientId", "organizationId"\) REFERENCES "Client"\("id", "organizationId"\) ON DELETE CASCADE/);
        expect(code).toMatch(/FOREIGN KEY \("fiscalYearId", "organizationId"\) REFERENCES "FiscalYear"\("id", "organizationId"\) ON DELETE CASCADE/);
        expect(code).toMatch(/FOREIGN KEY \("journalEntryId"\) REFERENCES "JournalEntry"\("id"\) ON DELETE CASCADE/);
        expect(code).toContain(`CREATE UNIQUE INDEX "EeccEntryClass_fiscalYearId_purpose_journalEntryId_key"`);
    });
});

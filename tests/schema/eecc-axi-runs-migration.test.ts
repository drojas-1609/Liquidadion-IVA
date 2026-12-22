import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JOURNAL_KINDS } from "@/lib/accounting/journal";

const MIGRATION = "20261212102930_eecc_axi_runs";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();
// Las acciones referenciales de las FK (ON DELETE / ON UPDATE) no tocan datos existentes.
const ddl = code.replace(/ON (DELETE|UPDATE) (CASCADE|RESTRICT|SET NULL|NO ACTION)/g, "");

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("aditiva: una tabla nueva, una columna con valor por defecto y el tipo de asiento AXI (sin arrastrar el desvío del índice de IIBB)", () => {
        expect(ddl).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|RENAME|ALTER COLUMN)\b/i);
        expect(code).not.toMatch(/ALTER INDEX/i);
        expect(code).toContain(`ALTER TABLE "FiscalYear" ADD COLUMN "recpamTolerance" DECIMAL(15,2) NOT NULL DEFAULT 1;`);
        // El único DROP es el de la restricción de tipos de asiento, que se vuelve a crear con AXI.
        expect([...code.matchAll(/\bDROP\b[^;]*;/gi)].map((m) => m[0])).toEqual([`DROP CONSTRAINT "JournalEntry_kind_check";`]);
        for (const m of code.matchAll(/ALTER TABLE "(\w+)"/g)) expect(["FiscalYear", "EeccAxiRun", "JournalEntry"]).toContain(m[1]);
    });
    it("la restricción de tipos de asiento coincide con JOURNAL_KINDS de esta migración (DEPRECIATION llega en la 54, INVENTORY en la 55 e INVESTMENT en la 56)", () => {
        const m = code.match(/"JournalEntry_kind_check" CHECK \("kind" IN \(([^)]*)\)\)/);
        expect(m).not.toBeNull();
        expect(m![1].split(",").map((s) => s.trim().replace(/'/g, ""))).toEqual(JOURNAL_KINDS.filter((k) => k !== "AUDIT_ADJUSTMENT" && k !== "CASH_INVOICE" && k !== "MANUAL" && k !== "DEPRECIATION" && k !== "INVENTORY" && k !== "INVESTMENT"));
    });
    it("la tabla tiene RLS, sin políticas, con sus controles y FK en cascada al ejercicio", () => {
        expect(code).toContain(`CREATE TABLE "EeccAxiRun"`);
        expect(code).toContain(`ALTER TABLE "EeccAxiRun" ENABLE ROW LEVEL SECURITY;`);
        expect(code).not.toMatch(/CREATE POLICY/i);
        expect(code).toContain(`"EeccAxiRun_values_check" CHECK`);
        expect(code).toContain(`"FiscalYear_recpamTolerance_check" CHECK ("recpamTolerance" >= 0)`);
        expect(code).toMatch(/FOREIGN KEY \("fiscalYearId", "organizationId"\) REFERENCES "FiscalYear"\("id", "organizationId"\) ON DELETE CASCADE/);
        expect(code).toMatch(/FOREIGN KEY \("entryId"\) REFERENCES "JournalEntry"\("id"\) ON DELETE SET NULL/);
    });
});

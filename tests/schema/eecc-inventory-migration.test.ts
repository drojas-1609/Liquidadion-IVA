import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JOURNAL_KINDS } from "@/lib/accounting/journal";

const MIGRATION = "20261213001059_eecc_inventory";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();
// Las acciones referenciales de las FK (ON DELETE / ON UPDATE) no tocan datos existentes.
const ddl = code.replace(/ON (DELETE|UPDATE) (CASCADE|RESTRICT|SET NULL|NO ACTION)/g, "");

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("aditiva: dos tablas nuevas y el tipo de asiento INVENTORY (sin arrastrar el desvío del índice de IIBB)", () => {
        expect(ddl).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|RENAME|ALTER COLUMN|ADD COLUMN)\b/i);
        expect(code).not.toMatch(/ALTER INDEX/i);
        expect([...code.matchAll(/\bDROP\b[^;]*;/gi)].map((m) => m[0])).toEqual([`DROP CONSTRAINT "JournalEntry_kind_check";`]);
        for (const m of code.matchAll(/ALTER TABLE "(\w+)"/g)) expect(["EeccInventoryItem", "EeccInventoryRun", "JournalEntry"]).toContain(m[1]);
        expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["EeccInventoryItem", "EeccInventoryRun"]);
    });
    it("la restricción de tipos de asiento coincide con JOURNAL_KINDS de esta migración (INVESTMENT llega en la 56)", () => {
        const m = code.match(/"JournalEntry_kind_check" CHECK \("kind" IN \(([^)]*)\)\)/);
        expect(m).not.toBeNull();
        expect(m![1].split(",").map((s) => s.trim().replace(/'/g, ""))).toEqual(JOURNAL_KINDS.filter((k) => k !== "AUDIT_ADJUSTMENT" && k !== "CASH_INVOICE" && k !== "MANUAL" && k !== "INVESTMENT"));
    });
    it("RLS sin políticas, controles de valores y FK: cascada al cliente y al ejercicio, la cuenta con recuento no se borra", () => {
        for (const t of ["EeccInventoryItem", "EeccInventoryRun"]) expect(code).toContain(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
        expect(code).not.toMatch(/CREATE POLICY/i);
        expect(code).toContain(`"EeccInventoryItem_values_check" CHECK`);
        expect(code).toContain(`"EeccInventoryRun_values_check" CHECK`);
        expect([...code.matchAll(/FOREIGN KEY \("clientId", "organizationId"\) REFERENCES "Client"\("id", "organizationId"\) ON DELETE CASCADE/g)]).toHaveLength(2);
        expect([...code.matchAll(/FOREIGN KEY \("fiscalYearId", "organizationId"\) REFERENCES "FiscalYear"\("id", "organizationId"\) ON DELETE CASCADE/g)]).toHaveLength(2);
        for (const c of ["accountId", "cmvAccountId"]) expect(code).toMatch(new RegExp(`FOREIGN KEY \\("${c}"\\) REFERENCES "ChartAccount"\\("id"\\) ON DELETE RESTRICT`));
        expect(code).toMatch(/FOREIGN KEY \("entryId"\) REFERENCES "JournalEntry"\("id"\) ON DELETE SET NULL/);
        expect(code).toContain(`CREATE UNIQUE INDEX "EeccInventoryRun_fiscalYearId_key"`);
    });
});

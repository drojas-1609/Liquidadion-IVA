import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ANNEXES, CASH_FLOW_CLASSES, ER_GROUPS, ESP_GROUPS, EXPENSE_DESTINATIONS, EXPENSE_FUNCTIONS, EXPENSE_NATURES, RESOURCE_TYPES, TERM_CLASSES } from "@/lib/eecc/catalog";

const MIGRATION = "20261220145905_eecc_esfl_datos";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("no modifica datos: sólo agrega columnas y reemplaza la restricción de valores", () => {
        expect(code).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|RENAME|ALTER COLUMN|DROP COLUMN|DROP TABLE)\b/i);
        expect(code).not.toMatch(/ALTER INDEX/i);
        expect([...code.matchAll(/DROP CONSTRAINT "(\w+)"/g)].map((m) => m[1])).toEqual(["ChartAccount_eecc_check"]);
        for (const m of code.matchAll(/ADD COLUMN "(\w+)" ([^,;]+)/g)) {
            expect(/NOT NULL/.test(m[2]) ? /DEFAULT/.test(m[2]) : true, m[1]).toBe(true);
        }
    });
    it("la restricción nueva admite todos los valores del catálogo", () => {
        const check = code.slice(code.indexOf(`ADD CONSTRAINT "ChartAccount_eecc_check"`));
        const lists: [string, readonly string[]][] = [
            ["eeccEspGroup", ESP_GROUPS], ["eeccTermClass", TERM_CLASSES], ["eeccErGroup", ER_GROUPS], ["eeccExpenseFunction", EXPENSE_FUNCTIONS],
            ["eeccExpenseNature", EXPENSE_NATURES], ["eeccAnnex", ANNEXES], ["eeccCashFlow", CASH_FLOW_CLASSES],
            ["eeccResourceType", RESOURCE_TYPES], ["eeccExpenseDestination", EXPENSE_DESTINATIONS],
        ];
        for (const [col, values] of lists) {
            const m = check.match(new RegExp(`"${col}" IN \\(([^)]*)\\)`));
            expect(m, col).not.toBeNull();
            expect(m![1].split(",").map((x) => x.trim().replace(/'/g, "")), col).toEqual([...values]);
        }
        expect(code).toContain(`"ClientCorporate_esfl_check" CHECK`);
    });
});

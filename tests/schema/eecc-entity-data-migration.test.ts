import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261211090000_eecc_entity_data";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();
// Las acciones referenciales de las FK (ON DELETE / ON UPDATE) no tocan datos existentes.
const ddl = code.replace(/ON (DELETE|UPDATE) (CASCADE|RESTRICT|SET NULL|NO ACTION)/g, "");
const TABLES = ["ClientCorporate", "ClientPartner", "ClientOfficer", "ClientMinute", "ClientCapitalEvent", "ClientContribution", "ClientPartnerLoan", "StudioAuditor"];

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("aditiva: no modifica ni borra datos ni objetos existentes", () => {
        expect(ddl).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|DROP|RENAME|ALTER COLUMN)\b/i);
        expect(code).not.toMatch(/ALTER INDEX/i);
        // Columnas nuevas en tablas existentes: nullable o con valor por defecto.
        for (const m of code.matchAll(/ADD COLUMN "(\w+)" ([^,;]+)/g)) {
            expect(/NOT NULL/.test(m[2]) ? /DEFAULT/.test(m[2]) : true, m[1]).toBe(true);
        }
    });
    it("crea las tablas nuevas con RLS y sin políticas", () => {
        for (const t of TABLES) {
            expect(code).toContain(`CREATE TABLE "${t}"`);
            expect(code).toContain(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
        }
        expect(code).not.toMatch(/CREATE POLICY/i);
        expect(code).toContain(`"ChartAccount_eecc_check" CHECK`);
        expect(code).toContain(`"FiscalYear_eecc_check" CHECK`);
    });
});

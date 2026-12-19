import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261218231411_eecc_partner_account_note_texts";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();
// Las acciones referenciales de las FK (ON DELETE / ON UPDATE) no tocan datos existentes.
const ddl = code.replace(/ON (DELETE|UPDATE) (CASCADE|RESTRICT|SET NULL|NO ACTION)/g, "");

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("aditiva: una columna opcional y una tabla nueva (sin arrastrar el desvío del índice de IIBB)", () => {
        expect(ddl).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|RENAME|ALTER COLUMN|DROP)\b/i);
        expect(code).not.toMatch(/ALTER INDEX/i);
        expect([...code.matchAll(/ADD COLUMN\s+"(\w+)" (\w+)([^,;]*)/g)].map((m) => [m[1], m[2], m[3].trim()])).toEqual([["eeccPartnerId", "TEXT", ""]]);
        expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["EeccNoteText"]);
        for (const m of code.matchAll(/ALTER TABLE "(\w+)"/g)) expect(["ChartAccount", "EeccNoteText"]).toContain(m[1]);
    });
    it("el socio se vincula sólo dentro del mismo cliente y organización, y no se puede borrar si tiene cuentas", () => {
        expect(code).toMatch(/FOREIGN KEY \("eeccPartnerId", "clientId", "organizationId"\) REFERENCES "ClientPartner"\("id", "clientId", "organizationId"\) ON DELETE RESTRICT/);
    });
    it("textos de notas: RLS sin políticas, uno por nota y ejercicio, en cascada al cliente y al ejercicio", () => {
        expect(code).toContain(`ALTER TABLE "EeccNoteText" ENABLE ROW LEVEL SECURITY;`);
        expect(code).not.toMatch(/CREATE POLICY/i);
        expect(code).toContain(`CREATE UNIQUE INDEX "EeccNoteText_fiscalYearId_noteKey_key"`);
        expect(code).toMatch(/FOREIGN KEY \("clientId", "organizationId"\) REFERENCES "Client"\("id", "organizationId"\) ON DELETE CASCADE/);
        expect(code).toMatch(/FOREIGN KEY \("fiscalYearId", "organizationId"\) REFERENCES "FiscalYear"\("id", "organizationId"\) ON DELETE CASCADE/);
    });
});

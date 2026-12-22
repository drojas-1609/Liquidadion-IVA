import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261212090000_facpce_indices";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();
// Las acciones referenciales de las FK (ON DELETE / ON UPDATE) no tocan datos existentes.
const ddl = code.replace(/ON (DELETE|UPDATE) (CASCADE|RESTRICT|SET NULL|NO ACTION)/g, "");
const TABLES = ["FacpceIndex", "FacpceIndexImport"];

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("aditiva: sólo crea tablas nuevas (no arrastra el desvío del índice de IIBB)", () => {
        expect(ddl).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|DROP|RENAME|ALTER COLUMN|ADD COLUMN)\b/i);
        expect(code).not.toMatch(/ALTER INDEX/i);
        for (const m of code.matchAll(/ALTER TABLE "(\w+)"/g)) expect(TABLES, m[1]).toContain(m[1]);
    });
    it("crea las tablas con RLS, sin políticas y con sus controles", () => {
        for (const t of TABLES) {
            expect(code).toContain(`CREATE TABLE "${t}"`);
            expect(code).toContain(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
            expect(code).toContain(`"${t}_values_check" CHECK`);
        }
        expect(code).not.toMatch(/CREATE POLICY/i);
        expect(code).toContain(`"sourceUrl" LIKE 'https://www.facpce.org.ar/%'`);
    });
});

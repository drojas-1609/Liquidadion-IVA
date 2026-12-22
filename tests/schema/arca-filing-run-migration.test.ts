import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261221150000_arca_filing_run";
const code = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
    .split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("es aditiva: sólo crea ArcaFilingRun, con RLS y una carga en curso por cliente", () => {
        expect(code).not.toMatch(/\b((?<!ON )UPDATE|DELETE FROM|TRUNCATE|RENAME|ALTER COLUMN|ALTER INDEX|DROP)\b/i);
        expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["ArcaFilingRun"]);
        expect(new Set([...code.matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]))).toEqual(new Set(["ArcaFilingRun"]));
        expect(code).toContain(`ALTER TABLE "ArcaFilingRun" ENABLE ROW LEVEL SECURITY;`);
        expect(code).toContain(`CREATE UNIQUE INDEX "ArcaFilingRun_one_running_per_client" ON "ArcaFilingRun"("organizationId", "clientId") WHERE "status" = 'RUNNING';`);
    });
});

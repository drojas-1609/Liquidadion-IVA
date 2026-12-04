import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261207090000_chart_legacy_code";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("aditiva: una columna nullable con CHECK y un índice; no toca datos", () => {
        expect(code).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|DROP|RENAME|ALTER COLUMN)\b/i);
        expect(code).toBe(
            `ALTER TABLE "ChartAccount" ADD COLUMN "legacyCode" VARCHAR(40); `
            + `ALTER TABLE "ChartAccount" ADD CONSTRAINT "ChartAccount_legacyCode_check" CHECK ("legacyCode" IS NULL OR length(btrim("legacyCode")) BETWEEN 1 AND 40); `
            + `CREATE INDEX "ChartAccount_clientId_legacyCode_idx" ON "ChartAccount"("clientId", "legacyCode");`,
        );
    });
});

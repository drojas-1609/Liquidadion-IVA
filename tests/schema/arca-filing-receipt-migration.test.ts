import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261223002625_arca_filing_receipt";
const code = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
    .split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("es aditiva: sólo crea ArcaFilingReceipt, con RLS y un documento de cada tipo por período", () => {
        expect(code).not.toMatch(/\b((?<!ON )UPDATE|DELETE FROM|TRUNCATE|RENAME|ALTER COLUMN|ALTER INDEX|DROP)\b/i);
        expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["ArcaFilingReceipt"]);
        expect(new Set([...code.matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]))).toEqual(new Set(["ArcaFilingReceipt"]));
        expect(code).toContain(`ALTER TABLE "ArcaFilingReceipt" ENABLE ROW LEVEL SECURITY;`);
        expect(code).toContain(`ON "ArcaFilingReceipt"("periodId", "organizationId", "kind")`);
    });
});

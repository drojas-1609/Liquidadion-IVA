import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261223050638_tax_due";
const code = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
    .split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("es aditiva: crea dos tablas con RLS y sólo reemplaza el índice de aviso abierto para sumar el tipo", () => {
        expect(code).not.toMatch(/\b((?<!ON )UPDATE|DELETE FROM|TRUNCATE|RENAME|ALTER COLUMN|DROP (?!INDEX "ClientDispatch_open_key"))\b/i);
        expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["TaxDue", "TaxReceiptUpload"]);
        expect(new Set([...code.matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]))).toEqual(new Set(["ClientDispatch", "TaxDue", "TaxReceiptUpload"]));
        for (const table of ["TaxDue", "TaxReceiptUpload"]) expect(code).toContain(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`);
        expect(code).toContain(`ADD COLUMN "kind" VARCHAR(8) NOT NULL DEFAULT 'FILING'`);
        expect(code).toContain(`ON "ClientDispatch"("periodId", "tax", "kind") WHERE "status" IN ('PENDING', 'TAKEN')`);
    });
});

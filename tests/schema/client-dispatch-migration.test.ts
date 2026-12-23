import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261223014153_client_dispatch";
const code = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
    .split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("es aditiva: crea ClientDispatch con RLS y un solo envío abierto, y sólo amplía los tipos de comprobante", () => {
        expect(code).not.toMatch(/\b((?<!ON )UPDATE|DELETE FROM|TRUNCATE|RENAME|ALTER COLUMN|DROP (?!CONSTRAINT "ArcaFilingReceipt_kind_check"))\b/i);
        expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["ClientDispatch"]);
        expect(new Set([...code.matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]))).toEqual(new Set(["ClientDispatch", "ArcaFilingReceipt"]));
        expect(code).toContain(`ALTER TABLE "ClientDispatch" ENABLE ROW LEVEL SECURITY;`);
        expect(code).toContain(`ON "ClientDispatch"("periodId", "tax") WHERE "status" IN ('PENDING', 'TAKEN')`);
        expect(code).toContain(`CHECK ("kind" IN ('BOOK', 'BOOKFORM', 'BOOKVIEW', 'F2051', 'FORM'))`);
    });
});

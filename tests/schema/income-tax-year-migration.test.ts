import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const code = readFileSync(join(process.cwd(), "prisma/migrations/20261224205804_income_tax_year/migration.sql"), "utf8").replace(/--.*$/gm, "").replace(/\s+/g, " ");

it("sólo agrega ClientIncomeTaxYear, con RLS", () => {
    expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["ClientIncomeTaxYear"]);
    expect(code).toContain('ALTER TABLE "ClientIncomeTaxYear" ENABLE ROW LEVEL SECURITY;');
    expect(code).not.toMatch(/\b((?<!ON )UPDATE|DELETE FROM|TRUNCATE|RENAME|ALTER COLUMN|DROP)\b/i);
});

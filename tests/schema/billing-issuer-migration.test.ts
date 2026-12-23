import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261223043317_billing_issuer";
const code = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
    .split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("es aditiva: sólo crea BillingIssuer, con RLS y el punto elegido entre los informados por ARCA", () => {
        expect(code).not.toMatch(/\b((?<!ON )UPDATE|DELETE FROM|TRUNCATE|RENAME|ALTER COLUMN|DROP)\b/i);
        expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["BillingIssuer"]);
        expect(new Set([...code.matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]))).toEqual(new Set(["BillingIssuer"]));
        expect(code).toContain(`ALTER TABLE "BillingIssuer" ENABLE ROW LEVEL SECURITY;`);
        expect(code).toContain(`"status" = 'OK' AND "point" = ANY ("points")`);
    });
});

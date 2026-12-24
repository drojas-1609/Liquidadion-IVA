import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261224163057_billing_portal";
const code = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
    .split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("sólo agrega, con RLS; lo único que saca es el límite de un emisor", () => {
        expect(code.replace('DROP INDEX "BillingIssuer_enabled_key";', "")).not.toMatch(/\b((?<!ON )UPDATE|DELETE FROM|TRUNCATE|RENAME|ALTER COLUMN|DROP)\b/i);
        expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])).toEqual(["BillingInvitation"]);
        expect(code).toContain('ALTER TABLE "BillingInvitation" ENABLE ROW LEVEL SECURITY;');
    });
    it("la base garantiza un solo acceso activo por cliente", () => {
        expect(code).toContain('CREATE UNIQUE INDEX "BillingAccess_active_key" ON "BillingAccess"("clientId") WHERE "active"');
    });
});

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261223163824_client_mailbox";
const code = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
    .split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("es aditiva, con RLS en las tablas nuevas", () => {
        expect(code).not.toMatch(/\b((?<!ON )UPDATE|DELETE FROM|TRUNCATE|RENAME|ALTER COLUMN|DROP)\b/i);
        const tables = [...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1]);
        expect(tables).toEqual(["ClientMailbox", "VoucherEmail"]);
        for (const t of tables) expect(code).toContain(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
        expect([...code.matchAll(/ALTER TABLE "(\w+)"/g)].every((m) => tables.includes(m[1]))).toBe(true);
    });
});

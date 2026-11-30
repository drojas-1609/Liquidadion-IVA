import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261204090000_counterparty_arca_sync";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("es aditiva: columnas nullable, CHECK e índice; no borra, no actualiza ni cambia tipos", () => {
        expect(code).not.toMatch(/\b(DROP|UPDATE|DELETE|TRUNCATE|ALTER COLUMN|RENAME)\b/i);
        expect(code).not.toMatch(/NOT NULL/i);
        for (const col of ["origin", "arcaStatus", "arcaCheckedAt", "arcaChange"]) expect(code).toContain(`ADD COLUMN "${col}"`);
        expect(code).toContain(`CHECK ("arcaStatus" IS NULL OR "arcaStatus" IN ('PENDING', 'OK', 'NOT_FOUND', 'ERROR'))`);
        expect(code).toContain(`CREATE INDEX "ClientCounterparty_clientId_arcaStatus_idx"`);
    });
});

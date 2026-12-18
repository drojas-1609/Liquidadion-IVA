import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261214001132_fiscal_year_reopening";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("aditiva: no borra, no renombra ni modifica filas", () => {
        expect(code.replace(/ON (DELETE|UPDATE) (CASCADE|RESTRICT)/g, "")).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|DROP|RENAME|ALTER COLUMN)\b/i);
        expect(code).not.toContain("ClientIibbRateYear");
        expect(code).toContain(`ALTER TABLE "StudioAuditor" ADD COLUMN "email" VARCHAR(254);`);
        expect(code).toContain(`ALTER TABLE "FiscalYear" ADD COLUMN "auditorId" TEXT;`);
    });
    it("el firmante y la reapertura quedan atados a la misma organización (FK compuestas)", () => {
        expect(code).toContain(`CREATE UNIQUE INDEX "StudioAuditor_id_organizationId_key" ON "StudioAuditor"("id", "organizationId")`);
        expect(code).toContain(`FOREIGN KEY ("auditorId", "organizationId") REFERENCES "StudioAuditor"("id", "organizationId") ON DELETE RESTRICT`);
        expect(code).toContain(`FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE`);
        expect(code).toContain(`FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE`);
    });
    it("estados del aviso acotados, motivo no vacío y RLS activo", () => {
        expect(code).toContain(`CHECK ("noticeStatus" IN ('PENDING', 'SENT', 'NOT_CONFIGURED', 'BLOCKED_RECIPIENT', 'FAILED'))`);
        expect(code).toContain(`CHECK (length(btrim("reason")) > 0)`);
        expect(code).toContain(`ALTER TABLE "FiscalYearReopening" ENABLE ROW LEVEL SECURITY;`);
    });
});

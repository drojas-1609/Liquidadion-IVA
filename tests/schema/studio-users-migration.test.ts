import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Revisión estática de la migración EXPAND de Usuarios del estudio (NO
 * aplicada a DEV ni PROD). La prueba real contra PostgreSQL está en
 * tests/integration/users-permissions-pg.test.ts (scripts/pg-local-regression.sh).
 */

const repo = fileURLToPath(new URL("../../", import.meta.url));
const migrationsDir = repo + "prisma/migrations/";
const MIGRATION = "20261104120000_studio_users_permissions";
const PREVIOUS = "20261102120000_arca_production_controls";
const PREVIOUS_SHA256 = "1546bb960aee01bb4ad26871a3a22d4ba7f844b0215f64b293e5ef7f8ea2ca36";

const sql = readFileSync(migrationsDir + MIGRATION + "/migration.sql", "utf8");
const code = sql
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join(" ")
  .replace(/\s+/g, " ")
  .trim();
const schema = readFileSync(repo + "prisma/schema.prisma", "utf8");

describe(`migración ${MIGRATION} — revisión estática`, () => {
  it("sigue a la de ARCA sin cambiarla", () => {
    const allDirs = readdirSync(migrationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
        expect(allDirs.slice(-53)).toEqual(["20261110190000_supplier_purchase_account", "20261111100000_arca_sync", "20261111120000_arca_client_credential", "20261114160000_arca_sync_preview", "20261116000000_arca_initial_data", "20261117120000_tax_record_invoice_perceptions", "20261117130000_invoice_work_note", "20261118120000_supplier_other_taxes_rule", "20261118130000_tax_record_iibb_invoice_link", "20261118140000_tax_record_iibb_deductions", "20261119120000_period_iibb_position", "20261119120100_iibb_base_includes_exempt", "20261119140000_chart_of_accounts", "20261120090000_journal", "20261120120000_drive_backup", "20261120150000_payroll", "20261121090000_chart_subaccounts", "20261122090000_backup_constancias", "20261123090000_iibb_activity_base", "20261124090000_iibb_rate_years", "20261125090000_iibb_minimums", "20261126090000_iibb_additional_rates", "20261127090000_iibb_provider_cost_base", "20261128090000_iibb_provider_modes", "20261129090000_import_pending_rows", "20261130090000_client_counterparties", "20261130100000_client_counterparty_profile", "20261201090000_counterparty_activity_rules", "20261202090000_bank_reconciliation", "20261203090000_journal_books", "20261204090000_counterparty_arca_sync", "20261205090000_card_statements", "20261206090000_fiscal_years", "20261207090000_chart_legacy_code", "20261211090000_eecc_entity_data", "20261212090000_facpce_indices", "20261212102930_eecc_axi_runs", "20261212232652_eecc_fixed_assets", "20261213001059_eecc_inventory", "20261213091540_eecc_investments", "20261213174950_eecc_comparative", "20261213230806_eecc_entry_class", "20261213232431_journal_manual_entries", "20261214001132_fiscal_year_reopening", "20261214010000_cm_sales", "20261214040000_cm_points", "20261214050000_cm_article", "20261214210000_financial_account_formats", "20261214233000_payment_receipts", "20261215013000_financial_links", "20261215140000_invoice_payments", "20261215143741_journal_kind_manual_cash", "20261215160000_controls"]);
        const dirs = allDirs.slice(0, -53);
    expect(dirs.at(-1)).toBe("20261108120000_invoice_import_deletions");
    expect(dirs.at(-2)).toBe("20261107120000_vat_export_close_versions");
    expect(dirs.at(-3)).toBe("20261106120000_vat_credit_adjustments");
    expect(dirs.at(-4)).toBe("20261104230000_add_operator_role");
    expect(dirs.at(-5)).toBe(MIGRATION);
    expect(dirs.at(-6)).toBe(PREVIOUS);
    expect(createHash("sha256").update(readFileSync(migrationsDir + PREVIOUS + "/migration.sql")).digest("hex")).toBe(PREVIOUS_SHA256);
  });

  it("transaccional, con timeouts y sin operaciones destructivas sobre datos existentes", () => {
    expect(code.startsWith("BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '60s';")).toBe(true);
    expect(code.endsWith("COMMIT;")).toBe(true);
    expect(code).not.toMatch(/\b(DROP|TRUNCATE|RENAME|GRANT)\b|\bDELETE FROM\b|\bUPDATE "|\bINSERT INTO\b/i);
    expect(code).not.toMatch(/\bSET NOT NULL\b|\bALTER COLUMN\b/i);
  });

  it("compatibilidad: las membresías existentes conservan su acceso (ACTIVE, ALL, todos los módulos)", () => {
    expect(code).toContain(`ADD COLUMN "clientScope" "ClientScope" NOT NULL DEFAULT 'ALL'`);
    expect(code).toContain(`ADD COLUMN "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE'`);
    expect(code).toContain(`ADD COLUMN "modules" "AppModule"[] DEFAULT ARRAY['CLIENTS', 'IVA', 'ARCA_PADRON']::"AppModule"[]`);
    expect(code).toContain(`ADD COLUMN "disabledAt" TIMESTAMP(3)`);
    expect(code).toContain(`ADD COLUMN "seatLimit" INTEGER NOT NULL DEFAULT 5`);
    expect(schema).toMatch(/modules\s+AppModule\[\]\s+@default\(\[CLIENTS, IVA, ARCA_PADRON\]\)/);
  });

  it("integridad: FKs compuestas, índice parcial de pendientes, CHECKs y trigger del propietario", () => {
    expect(code).toContain(`FOREIGN KEY ("membershipId", "organizationId") REFERENCES "Membership"("id", "organizationId") ON DELETE CASCADE`);
    expect(code).toContain(`FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE`);
    expect(code).toContain(`CREATE UNIQUE INDEX "OrganizationInvitation_pending_email_key" ON "OrganizationInvitation"("organizationId", "email") WHERE "status" = 'PENDING'`);
    expect(code).toContain(`CHECK ("seatLimit" >= 1)`);
    expect(code).toContain(`CHECK ("role" <> 'OWNER')`);
    expect(code).toContain(`CHECK ("email" = lower(btrim("email")) AND length("email") > 0)`);
    expect(code).toContain(`BEFORE UPDATE OF "role", "status", "organizationId" OR DELETE ON "Membership"`);
    expect(code).not.toMatch(/\bauth\./);
  });

  it("tablas nuevas con RLS sin políticas y sin privilegios para PUBLIC ni roles de la API", () => {
    expect(code).toContain(`FOREACH t IN ARRAY ARRAY['MembershipClient', 'OrganizationInvitation']`);
    expect(code).toContain("ENABLE ROW LEVEL SECURITY");
    expect(code).toContain("REVOKE ALL ON TABLE %I FROM PUBLIC");
    expect(code).not.toMatch(/CREATE POLICY/i);
  });

  it("cierre de la Data API: RLS + REVOKE en todo public y en los privilegios por defecto, sin FORCE ni GRANT", () => {
    const block = code.slice(code.indexOf("DO $data_api$"), code.indexOf("$data_api$;") + 11);
    expect(block.length).toBeGreaterThan(100);
    expect(block).toContain("WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')");
    expect(block).toContain("ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY");
    expect(block).toContain("REVOKE ALL ON %s public.%I FROM PUBLIC");
    expect(block).toContain("REVOKE ALL ON FUNCTION %s FROM PUBLIC");
    expect(block).toContain("rolname IN ('anon', 'authenticated', 'service_role')");
    for (const kind of ["TABLES", "SEQUENCES", "FUNCTIONS"]) {
      expect(block).toContain(`ALTER DEFAULT PRIVILEGES REVOKE ALL ON ${kind} FROM %I`);
      expect(block).toContain(`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ${kind} FROM %I`);
    }
    expect(block).toContain("ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;");
    expect(code).not.toMatch(/FORCE ROW LEVEL SECURITY|DISABLE ROW LEVEL SECURITY/i);
    // Va dentro de la misma transacción (antes del COMMIT final).
    expect(code.indexOf("$data_api$;")).toBeLessThan(code.lastIndexOf("COMMIT;"));
  });
});

import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Revisión estática de 20261108120000_invoice_import_deletions (ADITIVA: una
 * tabla nueva vacía). La prueba real contra PostgreSQL está en
 * tests/integration/imported-invoice-edit-pg.test.ts.
 */
const repo = fileURLToPath(new URL("../../", import.meta.url));
const migrationsDir = repo + "prisma/migrations/";
const MIGRATION = "20261108120000_invoice_import_deletions";
const PREVIOUS = "20261107120000_vat_export_close_versions";
/** Checksum aplicado en DEV (esyfpakajthdifhnhcew) el 06/11/2026. */
const PREVIOUS_SHA256 = "e2f768ad2b81ba05e856fed098e48ae5201dee187875d36188875b8692fc5f73";

const sql = readFileSync(migrationsDir + MIGRATION + "/migration.sql", "utf8");
const code = sql
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join(" ")
  .replace(/\s+/g, " ")
  .trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
  it("es la última y sigue a la de exportación y cierre sin cambiarla", () => {
    const allDirs = readdirSync(migrationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
        expect(allDirs.slice(-53)).toEqual(["20261110190000_supplier_purchase_account", "20261111100000_arca_sync", "20261111120000_arca_client_credential", "20261114160000_arca_sync_preview", "20261116000000_arca_initial_data", "20261117120000_tax_record_invoice_perceptions", "20261117130000_invoice_work_note", "20261118120000_supplier_other_taxes_rule", "20261118130000_tax_record_iibb_invoice_link", "20261118140000_tax_record_iibb_deductions", "20261119120000_period_iibb_position", "20261119120100_iibb_base_includes_exempt", "20261119140000_chart_of_accounts", "20261120090000_journal", "20261120120000_drive_backup", "20261120150000_payroll", "20261121090000_chart_subaccounts", "20261122090000_backup_constancias", "20261123090000_iibb_activity_base", "20261124090000_iibb_rate_years", "20261125090000_iibb_minimums", "20261126090000_iibb_additional_rates", "20261127090000_iibb_provider_cost_base", "20261128090000_iibb_provider_modes", "20261129090000_import_pending_rows", "20261130090000_client_counterparties", "20261130100000_client_counterparty_profile", "20261201090000_counterparty_activity_rules", "20261202090000_bank_reconciliation", "20261203090000_journal_books", "20261204090000_counterparty_arca_sync", "20261205090000_card_statements", "20261206090000_fiscal_years", "20261207090000_chart_legacy_code", "20261211090000_eecc_entity_data", "20261212090000_facpce_indices", "20261212102930_eecc_axi_runs", "20261212232652_eecc_fixed_assets", "20261213001059_eecc_inventory", "20261213091540_eecc_investments", "20261213174950_eecc_comparative", "20261213230806_eecc_entry_class", "20261213232431_journal_manual_entries", "20261214001132_fiscal_year_reopening", "20261214010000_cm_sales", "20261214040000_cm_points", "20261214050000_cm_article", "20261214210000_financial_account_formats", "20261214233000_payment_receipts", "20261215013000_financial_links", "20261215140000_invoice_payments", "20261215143741_journal_kind_manual_cash", "20261215160000_controls"]);
        const dirs = allDirs.slice(0, -53);
    expect(dirs.at(-1)).toBe(MIGRATION);
    expect(dirs.at(-2)).toBe(PREVIOUS);
    expect(createHash("sha256").update(readFileSync(migrationsDir + PREVIOUS + "/migration.sql")).digest("hex")).toBe(PREVIOUS_SHA256);
  });

  it("transaccional, con timeouts, sólo una tabla nueva y sin tocar filas existentes", () => {
    expect(code.startsWith("BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '60s';")).toBe(true);
    expect(code.endsWith("COMMIT;")).toBe(true);
    expect(code).not.toMatch(/\b(DROP|TRUNCATE|RENAME|GRANT)\b|\bDELETE FROM\b|\bUPDATE "|\bINSERT INTO\b|\bALTER TABLE "Invoice"/i);
    expect(code.match(/CREATE TABLE/g)).toHaveLength(1);
    expect(code).toContain(`CREATE TABLE "InvoiceImportDeletion"`);
  });

  it("sin datos de la contraparte: huella SHA-256 de la clave, tipo, punto de venta y número", () => {
    expect(code).toContain(`"keyHash" CHAR(64) NOT NULL`);
    expect(code).toContain(`"keyHash" ~ '^[0-9a-f]{64}$'`);
    expect(code).not.toMatch(/counterparty|Doc(Type|Number)|entityCuit|"name"/i);
    expect(code).toContain(`CREATE UNIQUE INDEX "InvoiceImportDeletion_organizationId_clientId_keyHash_key" ON "InvoiceImportDeletion"("organizationId", "clientId", "keyHash");`);
    expect(code).toContain(`"category" IN ('SALES', 'PURCHASES')`);
  });

  it("FK compuesta al cliente (CASCADE) y al perfil (SET NULL); RLS sin políticas y sin privilegios para la API", () => {
    expect(code).toContain(`FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE`);
    expect(code).toContain(`FOREIGN KEY ("deletedById") REFERENCES "Profile"("id") ON DELETE SET NULL`);
    expect(code).toContain(`ALTER TABLE "InvoiceImportDeletion" ENABLE ROW LEVEL SECURITY;`);
    expect(code).toContain(`REVOKE ALL ON TABLE "InvoiceImportDeletion" FROM PUBLIC;`);
    expect(code).toContain(`rolname IN ('anon', 'authenticated', 'service_role')`);
    expect(code).not.toMatch(/CREATE POLICY/i);
  });
});

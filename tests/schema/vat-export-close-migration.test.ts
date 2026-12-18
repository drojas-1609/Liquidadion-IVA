import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Revisión estática de 20261107120000_vat_export_close_versions (ADITIVA). La
 * prueba real contra PostgreSQL está en tests/integration/vat-export-close-pg.test.ts.
 */
const repo = fileURLToPath(new URL("../../", import.meta.url));
const migrationsDir = repo + "prisma/migrations/";
const MIGRATION = "20261107120000_vat_export_close_versions";
const PREVIOUS = "20261106120000_vat_credit_adjustments";
const PREVIOUS_SHA256 = "5093b64d9a968a736455a3e03c79ebae1c3e075c3da00c9ebd685e5ade156151";

const sql = readFileSync(migrationsDir + MIGRATION + "/migration.sql", "utf8");
const code = sql
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join(" ")
  .replace(/\s+/g, " ")
  .trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
  it("sigue a la de ajustes al crédito fiscal sin cambiarla; sólo la sigue la de importados eliminados", () => {
    const allDirs = readdirSync(migrationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
        expect(allDirs.slice(-53)).toEqual(["20261110190000_supplier_purchase_account", "20261111100000_arca_sync", "20261111120000_arca_client_credential", "20261114160000_arca_sync_preview", "20261116000000_arca_initial_data", "20261117120000_tax_record_invoice_perceptions", "20261117130000_invoice_work_note", "20261118120000_supplier_other_taxes_rule", "20261118130000_tax_record_iibb_invoice_link", "20261118140000_tax_record_iibb_deductions", "20261119120000_period_iibb_position", "20261119120100_iibb_base_includes_exempt", "20261119140000_chart_of_accounts", "20261120090000_journal", "20261120120000_drive_backup", "20261120150000_payroll", "20261121090000_chart_subaccounts", "20261122090000_backup_constancias", "20261123090000_iibb_activity_base", "20261124090000_iibb_rate_years", "20261125090000_iibb_minimums", "20261126090000_iibb_additional_rates", "20261127090000_iibb_provider_cost_base", "20261128090000_iibb_provider_modes", "20261129090000_import_pending_rows", "20261130090000_client_counterparties", "20261130100000_client_counterparty_profile", "20261201090000_counterparty_activity_rules", "20261202090000_bank_reconciliation", "20261203090000_journal_books", "20261204090000_counterparty_arca_sync", "20261205090000_card_statements", "20261206090000_fiscal_years", "20261207090000_chart_legacy_code", "20261211090000_eecc_entity_data", "20261212090000_facpce_indices", "20261212102930_eecc_axi_runs", "20261212232652_eecc_fixed_assets", "20261213001059_eecc_inventory", "20261213091540_eecc_investments", "20261213174950_eecc_comparative", "20261213230806_eecc_entry_class", "20261213232431_journal_manual_entries", "20261214001132_fiscal_year_reopening", "20261214010000_cm_sales", "20261214040000_cm_points", "20261214050000_cm_article", "20261214210000_financial_account_formats", "20261214233000_payment_receipts", "20261215013000_financial_links", "20261215140000_invoice_payments", "20261215143741_journal_kind_manual_cash", "20261215160000_controls"]);
        const dirs = allDirs.slice(0, -53);
    expect(dirs.at(-1)).toBe("20261108120000_invoice_import_deletions");
    expect(dirs.at(-2)).toBe(MIGRATION);
    expect(dirs.at(-3)).toBe(PREVIOUS);
    expect(createHash("sha256").update(readFileSync(migrationsDir + PREVIOUS + "/migration.sql")).digest("hex")).toBe(PREVIOUS_SHA256);
  });

  it("transaccional, con timeouts y sin operaciones destructivas ni cambios de filas", () => {
    expect(code.startsWith("BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '60s';")).toBe(true);
    expect(code.endsWith("COMMIT;")).toBe(true);
    expect(code).not.toMatch(/\b(DROP|TRUNCATE|RENAME|GRANT)\b|\bDELETE FROM\b|\bUPDATE "|\bINSERT INTO\b/i);
    expect(code).not.toMatch(/\bSET NOT NULL\b|\bALTER COLUMN\b/i);
  });

  it("clasificaciones de Invoice: nullable (sin inferir) salvo dación en pago false, y CHECK por categoría", () => {
    expect(code).toContain(`ALTER TABLE "Invoice" ADD COLUMN "activityCode" VARCHAR(6), ADD COLUMN "buyerType" "BuyerType", ADD COLUMN "dationInPayment" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "purchaseCreditConcept" "PurchaseCreditConcept", ADD COLUMN "saleOperationType" "SaleOperationType";`);
    expect(code).toContain(`CREATE TYPE "SaleOperationType" AS ENUM ('GOODS_SERVICES', 'CAPITAL_GOODS');`);
    expect(code).toContain(`CREATE TYPE "BuyerType" AS ENUM ('RESPONSABLE_INSCRIPTO', 'MONOTRIBUTO', 'CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO');`);
    expect(code).toContain(`CREATE TYPE "PurchaseCreditConcept" AS ENUM ('GOODS', 'LEASES', 'SERVICES', 'CAPITAL_GOODS');`);
    expect(code).toContain(`"Invoice_export_classification_check"`);
    expect(code).toContain(`VALIDATE CONSTRAINT "Invoice_export_classification_check"`);
    expect(code).toContain(`"activityCode" ~ '^[0-9]{6}$'`);
  });

  it("libre disponibilidad anterior con default (sin reescritura) y CHECK >= 0", () => {
    expect(code).toContain(`ALTER TABLE "PeriodVatSettings" ADD COLUMN "previousFreeBalance" DECIMAL(18,2) NOT NULL DEFAULT 0, ADD COLUMN "previousFreeBalanceReference" VARCHAR(120);`);
    expect(code).toContain(`CHECK ("previousFreeBalance" >= 0)`);
  });

  it("detalle del F.2051 en TaxRecord: nullable, CHECK de formato y naturaleza, únicos parciales y FK RESTRICT al comprobante", () => {
    expect(code).toContain(`CREATE TYPE "TaxRecordNature" AS ENUM ('RETENTION', 'PERCEPTION', 'CUSTOMS_PERCEPTION');`);
    expect(code).toContain(`"taxCode" IN (767, 216)`);
    expect(code).toContain(`("invoiceId" IS NULL OR "nature" = 'PERCEPTION')`);
    expect(code).toContain(`CREATE UNIQUE INDEX "TaxRecord_invoice_key" ON "TaxRecord"("invoiceId") WHERE "invoiceId" IS NOT NULL;`);
    expect(code).toContain(`CREATE UNIQUE INDEX "TaxRecord_retention_certificate_key"`);
    expect(code).toContain(`CREATE UNIQUE INDEX "TaxRecord_perception_voucher_key"`);
    expect(code).toContain(`CREATE UNIQUE INDEX "TaxRecord_customs_perception_key"`);
    expect(code).toContain(`ALTER TABLE "TaxRecord" ADD CONSTRAINT "TaxRecord_invoiceId_organizationId_fkey" FOREIGN KEY ("invoiceId", "organizationId") REFERENCES "Invoice"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;`);
  });

  it("versiones cerradas: una vigente por período, FK RESTRICT al período, CHECK de estado", () => {
    expect(code).toContain(`CREATE UNIQUE INDEX "PeriodLiquidationVersion_periodId_version_key" ON "PeriodLiquidationVersion"("periodId", "version");`);
    expect(code).toContain(`CREATE UNIQUE INDEX "PeriodLiquidationVersion_current_key" ON "PeriodLiquidationVersion"("periodId") WHERE "supersededAt" IS NULL;`);
    expect(code).toContain(`REFERENCES "Period"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE`);
    expect(code).toContain(`(("packageZip" IS NULL) = ("packageSha256" IS NULL))`);
    expect(code).toContain(`("supersededAt" IS NOT NULL OR ("supersededById" IS NULL AND "reopenReason" IS NULL))`);
  });

  it("Data API cerrada para la tabla nueva: RLS sin políticas y REVOKE a PUBLIC y a los roles de Supabase", () => {
    expect(code).toContain(`ALTER TABLE "PeriodLiquidationVersion" ENABLE ROW LEVEL SECURITY;`);
    expect(code).toContain(`REVOKE ALL ON TABLE "PeriodLiquidationVersion" FROM PUBLIC;`);
    expect(code).toMatch(/rolname IN \('anon', 'authenticated', 'service_role'\)/);
    expect(code).not.toMatch(/CREATE POLICY/i);
  });
});

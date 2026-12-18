import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Revisión estática de la migración EXPAND de cierre y reapertura de períodos
 * (NO aplicada a DEV ni PROD). Aditiva: un enum, tres columnas (status NOT NULL
 * DEFAULT 'OPEN', closedAt y closedById nullable), la FK de closedById y un
 * CHECK de coherencia. La prueba real contra PostgreSQL se hace en DEV.
 */

const repo = fileURLToPath(new URL("../../", import.meta.url));
const migrationsDir = repo + "prisma/migrations/";
const MIGRATION = "20261009120000_period_close_reopen";
/** Checksums de las migraciones previas (aplicadas): no deben cambiar. */
const PRIOR_SHA256: Record<string, string> = {
  "0_init": "563767d5f4bcb541b98b2a58b478f68f02d77d38877b8d4f61ffe94450cab80e",
  "20260907213357_float_to_decimal": "7185f475c21798ea25e2b41d379c8e4c333409efce3d8e87c4caa3e0695d60c9",
  "20260908021123_org_auth_base": "418543554a79cbf8a8fed61209c674880210b50a8d4040be64ec40830a03c6aa",
  "20260908204819_org_scope_and_audit": "0553ac56ebac85ca6ff46d9e3c366b99c162dbb14d374d22502b50c219cc91e1",
  "20260925030000_invoice_accounting_model_expand": "cada8178b87d401de090854e8881670f243d60b1590a1ba98fe55bff176fa005",
  "20260925210133_invoice_counterparty_turiva_variant_expand": "7d473da450713be42f8b1b3dd767e62a5698d33ccf16241e873f4ee0b4b93032",
};

const sql = readFileSync(migrationsDir + MIGRATION + "/migration.sql", "utf8");
/** SQL sin comentarios y con espacios normalizados. */
const code = sql
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join(" ")
  .replace(/\s+/g, " ")
  .trim();
const statements = code.split(";").map((s) => s.trim()).filter(Boolean);
const schema = readFileSync(repo + "prisma/schema.prisma", "utf8");

describe(`migración ${MIGRATION} — revisión estática`, () => {
  it("se apila tras las previas sin cambiarlas (checksum); sólo la siguen migraciones posteriores conocidas", () => {
    // Migraciones posteriores, revisadas en su propio test (tests/schema/*).
    const LATER = ["20261025120000_client_profile_iibb_contacts", "20261027120000_activity_catalog_rate_origin", "20261028120000_arca_wsaa_ticket_cache", "20261102120000_arca_production_controls", "20261104120000_studio_users_permissions", "20261104230000_add_operator_role", "20261106120000_vat_credit_adjustments", "20261107120000_vat_export_close_versions", "20261108120000_invoice_import_deletions", "20261110190000_supplier_purchase_account", "20261111100000_arca_sync", "20261111120000_arca_client_credential", "20261114160000_arca_sync_preview", "20261116000000_arca_initial_data", "20261117120000_tax_record_invoice_perceptions", "20261117130000_invoice_work_note", "20261118120000_supplier_other_taxes_rule", "20261118130000_tax_record_iibb_invoice_link", "20261118140000_tax_record_iibb_deductions", "20261119120000_period_iibb_position", "20261119120100_iibb_base_includes_exempt", "20261119140000_chart_of_accounts", "20261120090000_journal", "20261120120000_drive_backup", "20261120150000_payroll", "20261121090000_chart_subaccounts", "20261122090000_backup_constancias", "20261123090000_iibb_activity_base", "20261124090000_iibb_rate_years", "20261125090000_iibb_minimums", "20261126090000_iibb_additional_rates", "20261127090000_iibb_provider_cost_base", "20261128090000_iibb_provider_modes", "20261129090000_import_pending_rows", "20261130090000_client_counterparties", "20261130100000_client_counterparty_profile", "20261201090000_counterparty_activity_rules", "20261202090000_bank_reconciliation", "20261203090000_journal_books", "20261204090000_counterparty_arca_sync", "20261205090000_card_statements", "20261206090000_fiscal_years", "20261207090000_chart_legacy_code", "20261211090000_eecc_entity_data", "20261212090000_facpce_indices", "20261212102930_eecc_axi_runs", "20261212232652_eecc_fixed_assets", "20261213001059_eecc_inventory", "20261213091540_eecc_investments", "20261213174950_eecc_comparative", "20261213230806_eecc_entry_class", "20261213232431_journal_manual_entries", "20261214001132_fiscal_year_reopening", "20261214010000_cm_sales", "20261214040000_cm_points", "20261214050000_cm_article", "20261214210000_financial_account_formats", "20261214233000_payment_receipts", "20261215013000_financial_links", "20261215140000_invoice_payments", "20261215143741_journal_kind_manual_cash", "20261215160000_controls"];
    const dirs = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    expect(dirs).toEqual([...Object.keys(PRIOR_SHA256), MIGRATION, ...LATER].sort());
    expect(dirs.indexOf(MIGRATION)).toBe(Object.keys(PRIOR_SHA256).length);
    for (const [m, sha] of Object.entries(PRIOR_SHA256)) {
      const hash = createHash("sha256").update(readFileSync(migrationsDir + m + "/migration.sql")).digest("hex");
      expect(hash, m).toBe(sha);
    }
  });

  /** Las 4 operaciones aditivas, sin cambios respecto del diff de Prisma (+ CHECK). */
  const OPERATIONS = [
    `CREATE TYPE "PeriodStatus" AS ENUM ('OPEN', 'CLOSED')`,
    `ALTER TABLE "Period" ADD COLUMN "closedAt" TIMESTAMP(3), ADD COLUMN "closedById" UUID, ADD COLUMN "status" "PeriodStatus" NOT NULL DEFAULT 'OPEN'`,
    `ALTER TABLE "Period" ADD CONSTRAINT "Period_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "Profile"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    `ALTER TABLE "Period" ADD CONSTRAINT "Period_closed_state_check" CHECK (("status" = 'CLOSED') = ("closedAt" IS NOT NULL))`,
  ];

  it("transacción explícita con límites exactos que envuelve las 4 operaciones aditivas, en orden", () => {
    expect(statements).toEqual([
      "BEGIN",
      "SET LOCAL lock_timeout = '5s'",
      "SET LOCAL statement_timeout = '60s'",
      ...OPERATIONS,
      "COMMIT",
    ]);
  });

  it("control de transacción único: un BEGIN al inicio, un COMMIT al final, sin ROLLBACK, SAVEPOINT ni SET fuera de LOCAL", () => {
    expect(statements.filter((s) => /^(BEGIN|START TRANSACTION|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(s))).toEqual(["BEGIN", "COMMIT"]);
    expect(statements[0]).toBe("BEGIN");
    expect(statements[statements.length - 1]).toBe("COMMIT");
    expect(statements.filter((s) => /^SET\b/i.test(s)).every((s) => /^SET LOCAL /.test(s))).toBe(true);
    expect(code).not.toMatch(/\b(ROLLBACK|SAVEPOINT|CONCURRENTLY)\b/i);
  });

  it("sin operaciones destructivas, backfill ni cambios fuera de Period", () => {
    // Las acciones referenciales de la FK no son DML: se excluyen antes de buscar.
    const dml = code.replace(/ON DELETE SET NULL ON UPDATE CASCADE/g, "");
    expect(dml).not.toMatch(/\b(DROP|DELETE|TRUNCATE|RENAME|UPDATE|INSERT)\b/i);
    expect(code).not.toMatch(/ALTER COLUMN/i);
    expect(code).not.toMatch(/ALTER TABLE "(?!Period")/);
  });

  it("closedById es UUID como Profile.id (verificado en el schema) y la FK usa SET NULL", () => {
    expect(schema).toMatch(/model Profile \{\s*id\s+String\s+@id @db\.Uuid/);
    expect(schema).toMatch(/closedById String\?\s+@db\.Uuid/);
    expect(schema).toMatch(/closedBy\s+Profile\?\s+@relation\("PeriodClosedBy", fields: \[closedById\], references: \[id\], onDelete: SetNull\)/);
    expect(schema).toMatch(/status\s+PeriodStatus @default\(OPEN\)/);
    expect(schema).toMatch(/enum PeriodStatus \{\s*OPEN\s*CLOSED\s*\}/);
  });

  it("CHECK de coherencia: espejo trivalente — nunca NULL; filas existentes (OPEN, closedAt NULL) lo cumplen", () => {
    // status es NOT NULL e "IS NOT NULL" nunca es NULL: la expresión es TRUE o FALSE.
    const check = (status: "OPEN" | "CLOSED", closedAt: Date | null) => (status === "CLOSED") === (closedAt !== null);
    expect(check("OPEN", null)).toBe(true);
    expect(check("CLOSED", new Date())).toBe(true);
    expect(check("OPEN", new Date())).toBe(false);
    expect(check("CLOSED", null)).toBe(false);
  });

  it("documenta el alcance: no congela la liquidación frente a defaultIibbRate", () => {
    expect(sql).toMatch(/NO congela la liquidación/);
    expect(sql).toMatch(/defaultIibbRate/);
  });
});

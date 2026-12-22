-- Contabilidad → Ejercicios contables (etapa 4, 30/11/2026): ejercicios del
-- cliente (el primero puede ser irregular) y asiento de APERTURA con los saldos
-- al inicio, a valores históricos y, en un libro separado, ajustados por
-- inflación (AXI). Cada asiento indica su libro: HISTORIC (todos los actuales)
-- o ADJUSTED.
-- Aditiva: tabla nueva, columnas con valor por defecto o nullable y CHECK
-- ampliado. No modifica datos existentes.

CREATE TABLE "FiscalYear" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID,
    CONSTRAINT "FiscalYear_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FiscalYear_dates_check" CHECK ("startDate" <= "endDate" AND "endDate" < "startDate" + INTERVAL '2 years' AND length(btrim("name")) >= 1)
);
CREATE UNIQUE INDEX "FiscalYear_clientId_startDate_key" ON "FiscalYear"("clientId", "startDate");
CREATE UNIQUE INDEX "FiscalYear_id_organizationId_key" ON "FiscalYear"("id", "organizationId");
CREATE INDEX "FiscalYear_organizationId_idx" ON "FiscalYear"("organizationId");
ALTER TABLE "FiscalYear" ADD CONSTRAINT "FiscalYear_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "JournalEntry" ADD COLUMN "ledger" VARCHAR(10) NOT NULL DEFAULT 'HISTORIC';
ALTER TABLE "JournalEntry" ADD COLUMN "fiscalYearId" TEXT;
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_ledger_check" CHECK ("ledger" IN ('HISTORIC', 'ADJUSTED'));
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "JournalEntry_fiscalYearId_idx" ON "JournalEntry"("fiscalYearId");

ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK', 'CARD_STATEMENT', 'OPENING'));

-- Tabla sólo del servidor (Prisma, rol propietario): RLS sin políticas.
ALTER TABLE "FiscalYear" ENABLE ROW LEVEL SECURITY;

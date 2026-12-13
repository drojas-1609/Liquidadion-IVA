-- EECC · Etapa E3a (12/12/2026): bienes de uso (Anexo I) e intangibles (Anexo II).
-- Registro de bienes por cliente y amortizaciones del ejercicio (papel de
-- trabajo y asiento propuesto en el libro histórico, tipo DEPRECIATION).
-- Aditiva: dos tablas nuevas y un tipo de asiento. No modifica datos existentes.

-- CreateTable
CREATE TABLE "FixedAsset" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "annex" VARCHAR(2) NOT NULL,
    "category" VARCHAR(80) NOT NULL,
    "description" VARCHAR(200) NOT NULL,
    "acquisitionDate" DATE NOT NULL,
    "cost" DECIMAL(15,2) NOT NULL,
    "usefulLifeYears" INTEGER NOT NULL,
    "assetAccountId" TEXT NOT NULL,
    "accumulatedAccountId" TEXT,
    "expenseAccountId" TEXT,
    "disposalDate" DATE,
    "disposalAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID,

    CONSTRAINT "FixedAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EeccFixedAssetRun" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'PROPOSED',
    "fingerprint" VARCHAR(64) NOT NULL,
    "blocked" BOOLEAN NOT NULL,
    "paper" JSONB NOT NULL,
    "entryId" TEXT,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "computedById" UUID NOT NULL,
    "postedAt" TIMESTAMP(3),
    "postedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EeccFixedAssetRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FixedAsset_clientId_organizationId_idx" ON "FixedAsset"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "FixedAsset_organizationId_idx" ON "FixedAsset"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccFixedAssetRun_fiscalYearId_key" ON "EeccFixedAssetRun"("fiscalYearId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccFixedAssetRun_entryId_key" ON "EeccFixedAssetRun"("entryId");

-- CreateIndex
CREATE INDEX "EeccFixedAssetRun_organizationId_idx" ON "EeccFixedAssetRun"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccFixedAssetRun_fiscalYearId_organizationId_key" ON "EeccFixedAssetRun"("fiscalYearId", "organizationId");

-- AddForeignKey
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_assetAccountId_fkey" FOREIGN KEY ("assetAccountId") REFERENCES "ChartAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_accumulatedAccountId_fkey" FOREIGN KEY ("accumulatedAccountId") REFERENCES "ChartAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_expenseAccountId_fkey" FOREIGN KEY ("expenseAccountId") REFERENCES "ChartAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_disposalAccountId_fkey" FOREIGN KEY ("disposalAccountId") REFERENCES "ChartAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccFixedAssetRun" ADD CONSTRAINT "EeccFixedAssetRun_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccFixedAssetRun" ADD CONSTRAINT "EeccFixedAssetRun_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Valores admitidos.
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_values_check" CHECK (
    "annex" IN ('I','II') AND length(btrim("category")) > 0 AND length(btrim("description")) > 0
    AND "cost" > 0 AND "usefulLifeYears" BETWEEN 0 AND 100
    AND ("disposalDate" IS NULL OR "disposalDate" >= "acquisitionDate")
    AND ("usefulLifeYears" = 0 OR ("accumulatedAccountId" IS NOT NULL AND "expenseAccountId" IS NOT NULL))
);
ALTER TABLE "EeccFixedAssetRun" ADD CONSTRAINT "EeccFixedAssetRun_values_check" CHECK (
    "status" IN ('PROPOSED','POSTED') AND "fingerprint" ~ '^[0-9a-f]{64}$'
    AND (("status" = 'POSTED') = ("postedAt" IS NOT NULL))
    AND (("postedAt" IS NULL) = ("postedById" IS NULL))
);

-- Asiento de amortizaciones del ejercicio.
ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK', 'CARD_STATEMENT', 'OPENING', 'AXI', 'DEPRECIATION'));

-- Acceso sólo por el servidor (igual que el resto de las tablas).
ALTER TABLE "FixedAsset" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EeccFixedAssetRun" ENABLE ROW LEVEL SECURITY;

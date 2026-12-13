-- EECC · Etapa E3c (13/12/2026): inversiones al cierre.
-- Tenencia al cierre desde la planilla del cliente (cantidad × cotización de cierre
-- × tipo de cambio), papel de trabajo y asiento de valuación contra resultados
-- financieros y por tenencia (tipo INVESTMENT, libro histórico).
-- Aditiva: dos tablas nuevas y un tipo de asiento. No modifica datos existentes.
-- Como en bienes de uso y de cambio, clave directa al cliente con cascada y
-- RESTRICT al plan de cuentas.

-- CreateTable
CREATE TABLE "EeccInvestmentItem" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "description" VARCHAR(200) NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'ARS',
    "quantity" DECIMAL(20,6) NOT NULL,
    "unitPrice" DECIMAL(20,6) NOT NULL,
    "exchangeRate" DECIMAL(20,6),
    "maturityDate" DATE,

    CONSTRAINT "EeccInvestmentItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EeccInvestmentRun" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "sourceName" VARCHAR(200) NOT NULL,
    "sourceSha256" VARCHAR(64) NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedById" UUID NOT NULL,
    "resultAccountId" TEXT,
    "status" VARCHAR(10) NOT NULL DEFAULT 'PROPOSED',
    "fingerprint" VARCHAR(64),
    "blocked" BOOLEAN NOT NULL DEFAULT false,
    "paper" JSONB,
    "computedAt" TIMESTAMP(3),
    "computedById" UUID,
    "entryId" TEXT,
    "postedAt" TIMESTAMP(3),
    "postedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EeccInvestmentRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EeccInvestmentItem_fiscalYearId_organizationId_idx" ON "EeccInvestmentItem"("fiscalYearId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccInvestmentItem_clientId_organizationId_idx" ON "EeccInvestmentItem"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccInvestmentItem_organizationId_idx" ON "EeccInvestmentItem"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccInvestmentRun_fiscalYearId_key" ON "EeccInvestmentRun"("fiscalYearId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccInvestmentRun_entryId_key" ON "EeccInvestmentRun"("entryId");

-- CreateIndex
CREATE INDEX "EeccInvestmentRun_clientId_organizationId_idx" ON "EeccInvestmentRun"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccInvestmentRun_organizationId_idx" ON "EeccInvestmentRun"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccInvestmentRun_fiscalYearId_organizationId_key" ON "EeccInvestmentRun"("fiscalYearId", "organizationId");

-- AddForeignKey
ALTER TABLE "EeccInvestmentItem" ADD CONSTRAINT "EeccInvestmentItem_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInvestmentItem" ADD CONSTRAINT "EeccInvestmentItem_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInvestmentItem" ADD CONSTRAINT "EeccInvestmentItem_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "ChartAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInvestmentRun" ADD CONSTRAINT "EeccInvestmentRun_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInvestmentRun" ADD CONSTRAINT "EeccInvestmentRun_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInvestmentRun" ADD CONSTRAINT "EeccInvestmentRun_resultAccountId_fkey" FOREIGN KEY ("resultAccountId") REFERENCES "ChartAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInvestmentRun" ADD CONSTRAINT "EeccInvestmentRun_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Valores admitidos.
ALTER TABLE "EeccInvestmentItem" ADD CONSTRAINT "EeccInvestmentItem_values_check" CHECK (
    "kind" IN ('FCI','TERM_DEPOSIT','SECURITY','OTHER') AND length(btrim("description")) > 0 AND "position" >= 1
    AND "currency" ~ '^[A-Z]{3}$' AND "quantity" >= 0 AND "unitPrice" >= 0
    AND ("exchangeRate" IS NULL OR "exchangeRate" > 0)
    AND (("currency" = 'ARS') = ("exchangeRate" IS NULL))
);
ALTER TABLE "EeccInvestmentRun" ADD CONSTRAINT "EeccInvestmentRun_values_check" CHECK (
    "status" IN ('PROPOSED','POSTED') AND "sourceSha256" ~ '^[0-9a-f]{64}$' AND length(btrim("sourceName")) > 0
    AND ("fingerprint" IS NULL OR "fingerprint" ~ '^[0-9a-f]{64}$')
    AND (("fingerprint" IS NULL) = ("paper" IS NULL))
    AND (("fingerprint" IS NULL) = ("computedAt" IS NULL))
    AND (("computedAt" IS NULL) = ("computedById" IS NULL))
    AND (("status" = 'POSTED') = ("postedAt" IS NOT NULL))
    AND (("postedAt" IS NULL) = ("postedById" IS NULL))
    AND ("status" = 'PROPOSED' OR "fingerprint" IS NOT NULL)
);

-- Asiento de valuación de inversiones al cierre.
ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK', 'CARD_STATEMENT', 'OPENING', 'AXI', 'DEPRECIATION', 'INVENTORY', 'INVESTMENT'));

-- Acceso sólo por el servidor (igual que el resto de las tablas).
ALTER TABLE "EeccInvestmentItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EeccInvestmentRun" ENABLE ROW LEVEL SECURITY;

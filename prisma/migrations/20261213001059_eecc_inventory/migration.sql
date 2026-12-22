-- EECC · Etapa E3b (13/12/2026): bienes de cambio (Anexo III).
-- Recuento al cierre desde la planilla de inventario del cliente (cantidad ×
-- costo de la última compra), papel de trabajo y asiento de existencia final
-- contra el costo de las mercaderías vendidas (tipo INVENTORY, libro histórico).
-- Aditiva: dos tablas nuevas y un tipo de asiento. No modifica datos existentes.
-- Ambas tablas tienen clave directa al cliente con cascada (como FixedAsset): así
-- borrar el cliente borra el recuento antes que el plan de cuentas, y borrar sólo
-- una cuenta con recuento sigue rechazándose (RESTRICT).

-- CreateTable
CREATE TABLE "EeccInventoryItem" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "code" VARCHAR(60),
    "description" VARCHAR(200) NOT NULL,
    "unit" VARCHAR(20),
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitCost" DECIMAL(18,4) NOT NULL,
    "lastPurchaseDate" DATE,

    CONSTRAINT "EeccInventoryItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EeccInventoryRun" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "sourceName" VARCHAR(200) NOT NULL,
    "sourceSha256" VARCHAR(64) NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedById" UUID NOT NULL,
    "cmvAccountId" TEXT,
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

    CONSTRAINT "EeccInventoryRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EeccInventoryItem_fiscalYearId_organizationId_idx" ON "EeccInventoryItem"("fiscalYearId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccInventoryItem_clientId_organizationId_idx" ON "EeccInventoryItem"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccInventoryItem_organizationId_idx" ON "EeccInventoryItem"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccInventoryRun_fiscalYearId_key" ON "EeccInventoryRun"("fiscalYearId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccInventoryRun_entryId_key" ON "EeccInventoryRun"("entryId");

-- CreateIndex
CREATE INDEX "EeccInventoryRun_clientId_organizationId_idx" ON "EeccInventoryRun"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccInventoryRun_organizationId_idx" ON "EeccInventoryRun"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccInventoryRun_fiscalYearId_organizationId_key" ON "EeccInventoryRun"("fiscalYearId", "organizationId");

-- AddForeignKey
ALTER TABLE "EeccInventoryItem" ADD CONSTRAINT "EeccInventoryItem_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInventoryItem" ADD CONSTRAINT "EeccInventoryItem_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInventoryItem" ADD CONSTRAINT "EeccInventoryItem_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "ChartAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInventoryRun" ADD CONSTRAINT "EeccInventoryRun_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInventoryRun" ADD CONSTRAINT "EeccInventoryRun_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInventoryRun" ADD CONSTRAINT "EeccInventoryRun_cmvAccountId_fkey" FOREIGN KEY ("cmvAccountId") REFERENCES "ChartAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccInventoryRun" ADD CONSTRAINT "EeccInventoryRun_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Valores admitidos.
ALTER TABLE "EeccInventoryItem" ADD CONSTRAINT "EeccInventoryItem_values_check" CHECK (
    length(btrim("description")) > 0 AND "position" >= 1 AND "quantity" >= 0 AND "unitCost" >= 0
);
ALTER TABLE "EeccInventoryRun" ADD CONSTRAINT "EeccInventoryRun_values_check" CHECK (
    "status" IN ('PROPOSED','POSTED') AND "sourceSha256" ~ '^[0-9a-f]{64}$' AND length(btrim("sourceName")) > 0
    AND ("fingerprint" IS NULL OR "fingerprint" ~ '^[0-9a-f]{64}$')
    AND (("fingerprint" IS NULL) = ("paper" IS NULL))
    AND (("fingerprint" IS NULL) = ("computedAt" IS NULL))
    AND (("computedAt" IS NULL) = ("computedById" IS NULL))
    AND (("status" = 'POSTED') = ("postedAt" IS NOT NULL))
    AND (("postedAt" IS NULL) = ("postedById" IS NULL))
    AND ("status" = 'PROPOSED' OR "fingerprint" IS NOT NULL)
);

-- Asiento de existencia final (CMV por diferencia).
ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK', 'CARD_STATEMENT', 'OPENING', 'AXI', 'DEPRECIATION', 'INVENTORY'));

-- Acceso sólo por el servidor (igual que el resto de las tablas).
ALTER TABLE "EeccInventoryItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EeccInventoryRun" ENABLE ROW LEVEL SECURITY;

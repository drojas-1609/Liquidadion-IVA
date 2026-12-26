-- Bienes de uso: facturas de compra y de venta asociadas, precio de venta y tope de los autos (PRE-95). No toca datos existentes.

-- AlterTable
ALTER TABLE "FixedAsset" ADD COLUMN     "carCap" BOOLEAN,
ADD COLUMN     "disposalPrice" DECIMAL(15,2);

-- CreateTable
CREATE TABLE "FixedAssetInvoice" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,

    CONSTRAINT "FixedAssetInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FixedAssetInvoice_invoiceId_organizationId_idx" ON "FixedAssetInvoice"("invoiceId", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "FixedAssetInvoice_assetId_invoiceId_kind_key" ON "FixedAssetInvoice"("assetId", "invoiceId", "kind");

-- AddForeignKey
ALTER TABLE "FixedAssetInvoice" ADD CONSTRAINT "FixedAssetInvoice_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FixedAssetInvoice" ADD CONSTRAINT "FixedAssetInvoice_invoiceId_organizationId_fkey" FOREIGN KEY ("invoiceId", "organizationId") REFERENCES "Invoice"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Checks
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_disposalPrice_check" CHECK ("disposalPrice" IS NULL OR ("disposalPrice" >= 0 AND "disposalDate" IS NOT NULL));
ALTER TABLE "FixedAssetInvoice" ADD CONSTRAINT "FixedAssetInvoice_kind_check" CHECK ("kind" IN ('PURCHASE', 'SALE'));
ALTER TABLE "FixedAssetInvoice" ADD CONSTRAINT "FixedAssetInvoice_amount_check" CHECK ("amount" > 0);

-- Sin acceso por la Data API (la app usa la conexión del servidor).
ALTER TABLE "FixedAssetInvoice" ENABLE ROW LEVEL SECURITY;

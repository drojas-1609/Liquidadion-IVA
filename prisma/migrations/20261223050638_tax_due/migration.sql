-- Seguimiento del pago de IVA e Ingresos Brutos: VEP, avisos al cliente y comprobantes que sube. No toca datos existentes.

-- AlterTable
ALTER TABLE "ClientDispatch" ADD COLUMN     "kind" VARCHAR(8) NOT NULL DEFAULT 'FILING';

-- CreateTable
CREATE TABLE "TaxDue" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "tax" VARCHAR(4) NOT NULL,
    "dueDate" DATE,
    "vep" BYTEA,
    "vepSha256" CHAR(64),
    "remindedAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaxDue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxReceiptUpload" (
    "id" TEXT NOT NULL,
    "dueId" TEXT NOT NULL,
    "content" BYTEA NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "discardedAt" TIMESTAMP(3),

    CONSTRAINT "TaxReceiptUpload_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TaxDue_periodId_clientId_organizationId_idx" ON "TaxDue"("periodId", "clientId", "organizationId");

-- CreateIndex
CREATE INDEX "TaxDue_organizationId_dueDate_idx" ON "TaxDue"("organizationId", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "TaxDue_periodId_tax_key" ON "TaxDue"("periodId", "tax");

-- CreateIndex
CREATE UNIQUE INDEX "TaxReceiptUpload_dueId_sha256_key" ON "TaxReceiptUpload"("dueId", "sha256");

-- AddForeignKey
ALTER TABLE "TaxDue" ADD CONSTRAINT "TaxDue_periodId_clientId_organizationId_fkey" FOREIGN KEY ("periodId", "clientId", "organizationId") REFERENCES "Period"("id", "clientId", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxReceiptUpload" ADD CONSTRAINT "TaxReceiptUpload_dueId_fkey" FOREIGN KEY ("dueId") REFERENCES "TaxDue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Valores válidos.
ALTER TABLE "ClientDispatch" ADD CONSTRAINT "ClientDispatch_kind_check" CHECK ("kind" IN ('FILING', 'VEP', 'REMINDER'));
ALTER TABLE "TaxDue" ADD CONSTRAINT "TaxDue_tax_check" CHECK ("tax" IN ('IVA', 'IIBB'));
ALTER TABLE "TaxDue" ADD CONSTRAINT "TaxDue_vep_check" CHECK (("vep" IS NULL) = ("vepSha256" IS NULL));

-- Un solo aviso en curso por período, impuesto y tipo.
DROP INDEX "ClientDispatch_open_key";
CREATE UNIQUE INDEX "ClientDispatch_open_key" ON "ClientDispatch"("periodId", "tax", "kind") WHERE "status" IN ('PENDING', 'TAKEN');

-- Sin acceso por la Data API (la app usa la conexión del servidor).
ALTER TABLE "TaxDue" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TaxReceiptUpload" ENABLE ROW LEVEL SECURITY;

-- Emisión real de comprobantes y renglones clasificados por actividad (PRE-35). Aditiva: no toca datos existentes.

-- AlterTable
ALTER TABLE "BillingIssuer" ADD COLUMN     "enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "print" JSONB;

-- CreateTable
CREATE TABLE "BillingProduct" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "kind" VARCHAR(7) NOT NULL,
    "vat" VARCHAR(10),
    "activityCode" VARCHAR(6),
    "iibbActivityCode" VARCHAR(12),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillingProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceItem" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "description" VARCHAR(1000) NOT NULL,
    "kind" VARCHAR(7) NOT NULL,
    "vatRateCode" INTEGER,
    "netAmount" DECIMAL(18,2) NOT NULL,
    "vatAmount" DECIMAL(18,2) NOT NULL,
    "exemptAmount" DECIMAL(18,2) NOT NULL,
    "nonTaxedAmount" DECIMAL(18,2) NOT NULL,
    "activityCode" VARCHAR(6),
    "iibbActivityCode" VARCHAR(12),

    CONSTRAINT "InvoiceItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IssuedVoucher" (
    "id" UUID NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "service" VARCHAR(5) NOT NULL,
    "issuerCuit" CHAR(11) NOT NULL,
    "representativeCuit" CHAR(11) NOT NULL,
    "code" INTEGER NOT NULL,
    "point" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "requestId" BIGINT NOT NULL,
    "date" DATE NOT NULL,
    "rate" VARCHAR(20) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'RESERVED',
    "data" JSONB NOT NULL,
    "cae" CHAR(14),
    "caeDue" DATE,
    "messages" JSONB NOT NULL DEFAULT '[]',
    "invoiceId" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IssuedVoucher_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BillingProduct_clientId_organizationId_idx" ON "BillingProduct"("clientId", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "BillingProduct_clientId_name_key" ON "BillingProduct"("clientId", "name");

-- CreateIndex
CREATE INDEX "InvoiceItem_invoiceId_organizationId_idx" ON "InvoiceItem"("invoiceId", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceItem_invoiceId_position_key" ON "InvoiceItem"("invoiceId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "IssuedVoucher_invoiceId_key" ON "IssuedVoucher"("invoiceId");

-- CreateIndex
CREATE INDEX "IssuedVoucher_clientId_organizationId_createdAt_idx" ON "IssuedVoucher"("clientId", "organizationId", "createdAt");

-- AddForeignKey
ALTER TABLE "BillingProduct" ADD CONSTRAINT "BillingProduct_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceItem" ADD CONSTRAINT "InvoiceItem_invoiceId_organizationId_fkey" FOREIGN KEY ("invoiceId", "organizationId") REFERENCES "Invoice"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IssuedVoucher" ADD CONSTRAINT "IssuedVoucher_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IssuedVoucher" ADD CONSTRAINT "IssuedVoucher_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Valores válidos.
ALTER TABLE "BillingProduct" ADD CONSTRAINT "BillingProduct_kind_check" CHECK ("kind" IN ('PRODUCT', 'SERVICE'));
ALTER TABLE "BillingProduct" ADD CONSTRAINT "BillingProduct_vat_check" CHECK ("vat" IS NULL OR "vat" IN ('10.5', '21', '27', 'EXENTO', 'NO_GRAVADO'));
ALTER TABLE "BillingProduct" ADD CONSTRAINT "BillingProduct_activityCode_check" CHECK ("activityCode" IS NULL OR "activityCode" ~ '^[0-9]{6}$');
ALTER TABLE "InvoiceItem" ADD CONSTRAINT "InvoiceItem_kind_check" CHECK ("kind" IN ('PRODUCT', 'SERVICE'));
ALTER TABLE "InvoiceItem" ADD CONSTRAINT "InvoiceItem_activityCode_check" CHECK ("activityCode" IS NULL OR "activityCode" ~ '^[0-9]{6}$');
ALTER TABLE "InvoiceItem" ADD CONSTRAINT "InvoiceItem_amounts_check" CHECK ("netAmount" >= 0 AND "vatAmount" >= 0 AND "exemptAmount" >= 0 AND "nonTaxedAmount" >= 0);
ALTER TABLE "IssuedVoucher" ADD CONSTRAINT "IssuedVoucher_service_check" CHECK ("service" IN ('WSFE', 'WSFEX'));
ALTER TABLE "IssuedVoucher" ADD CONSTRAINT "IssuedVoucher_status_check" CHECK ("status" IN ('RESERVED', 'AUTHORIZED', 'REJECTED'));
ALTER TABLE "IssuedVoucher" ADD CONSTRAINT "IssuedVoucher_number_check" CHECK ("number" > 0 AND "point" BETWEEN 1 AND 99998);
-- Autorizado si y sólo si tiene CAE; sólo un autorizado se registra como venta.
ALTER TABLE "IssuedVoucher" ADD CONSTRAINT "IssuedVoucher_cae_check" CHECK (("status" = 'AUTHORIZED') = ("cae" IS NOT NULL AND "caeDue" IS NOT NULL) AND ("invoiceId" IS NULL OR "status" = 'AUTHORIZED'));

-- Emisión real: un solo cliente por organización y servicio, delegado y con punto de venta.
ALTER TABLE "BillingIssuer" ADD CONSTRAINT "BillingIssuer_enabled_check" CHECK (NOT "enabled" OR ("status" = 'OK' AND "point" IS NOT NULL AND "print" IS NOT NULL));
CREATE UNIQUE INDEX "BillingIssuer_enabled_key" ON "BillingIssuer"("organizationId", "service") WHERE "enabled";

-- Un número no se usa dos veces, y mientras uno espera respuesta no se pide otro del mismo tipo y punto de venta.
CREATE UNIQUE INDEX "IssuedVoucher_number_key" ON "IssuedVoucher"("issuerCuit", "service", "code", "point", "number") WHERE "status" <> 'REJECTED';
CREATE UNIQUE INDEX "IssuedVoucher_reserved_key" ON "IssuedVoucher"("issuerCuit", "service", "code", "point") WHERE "status" = 'RESERVED';

-- Sin acceso por la Data API (la app usa la conexión del servidor).
ALTER TABLE "BillingProduct" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InvoiceItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "IssuedVoucher" ENABLE ROW LEVEL SECURITY;

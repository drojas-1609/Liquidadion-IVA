-- Aviso al cliente de una declaración presentada, con sus comprobantes, y dos PDF más del Libro IVA.
-- Aditiva: crea ClientDispatch y amplía los tipos admitidos de ArcaFilingReceipt.

-- CreateTable
CREATE TABLE "ClientDispatch" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "tax" VARCHAR(4) NOT NULL,
    "subject" VARCHAR(200) NOT NULL,
    "message" VARCHAR(2000) NOT NULL,
    "fileName" VARCHAR(120) NOT NULL,
    "content" BYTEA NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
    "results" JSONB NOT NULL DEFAULT '[]',
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClientDispatch_periodId_clientId_organizationId_idx" ON "ClientDispatch"("periodId", "clientId", "organizationId");

-- CreateIndex
CREATE INDEX "ClientDispatch_organizationId_status_createdAt_idx" ON "ClientDispatch"("organizationId", "status", "createdAt");

-- AddForeignKey
ALTER TABLE "ClientDispatch" ADD CONSTRAINT "ClientDispatch_periodId_clientId_organizationId_fkey" FOREIGN KEY ("periodId", "clientId", "organizationId") REFERENCES "Period"("id", "clientId", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Valores válidos.
ALTER TABLE "ClientDispatch" ADD CONSTRAINT "ClientDispatch_tax_check" CHECK ("tax" IN ('IVA', 'IIBB'));
ALTER TABLE "ClientDispatch" ADD CONSTRAINT "ClientDispatch_status_check" CHECK ("status" IN ('PENDING', 'TAKEN', 'DONE', 'CANCELLED'));

-- Un solo envío abierto por período e impuesto: dos clics no avisan dos veces.
CREATE UNIQUE INDEX "ClientDispatch_open_key" ON "ClientDispatch"("periodId", "tax") WHERE "status" IN ('PENDING', 'TAKEN');

-- Sin acceso por la Data API (la app usa la conexión del servidor).
ALTER TABLE "ClientDispatch" ENABLE ROW LEVEL SECURITY;

-- F.2083 y vista previa del Libro IVA.
ALTER TABLE "ArcaFilingReceipt" DROP CONSTRAINT "ArcaFilingReceipt_kind_check";
ALTER TABLE "ArcaFilingReceipt" ADD CONSTRAINT "ArcaFilingReceipt_kind_check" CHECK ("kind" IN ('BOOK', 'BOOKFORM', 'BOOKVIEW', 'F2051', 'FORM'));

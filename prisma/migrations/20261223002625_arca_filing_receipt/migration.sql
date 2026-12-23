-- PRE-01 (etapa 3): acuses y formulario que ARCA entrega al presentar el IVA.
-- Aditiva: sólo crea ArcaFilingReceipt.

-- CreateTable
CREATE TABLE "ArcaFilingReceipt" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "content" BYTEA NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "transaction" VARCHAR(20),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArcaFilingReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ArcaFilingReceipt_periodId_organizationId_kind_key" ON "ArcaFilingReceipt"("periodId", "organizationId", "kind");

-- AddForeignKey
ALTER TABLE "ArcaFilingReceipt" ADD CONSTRAINT "ArcaFilingReceipt_periodId_organizationId_fkey" FOREIGN KEY ("periodId", "organizationId") REFERENCES "Period"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tipos válidos.
ALTER TABLE "ArcaFilingReceipt" ADD CONSTRAINT "ArcaFilingReceipt_kind_check" CHECK ("kind" IN ('BOOK', 'F2051', 'FORM'));

-- Sin acceso por la Data API (la app usa la conexión del servidor).
ALTER TABLE "ArcaFilingReceipt" ENABLE ROW LEVEL SECURITY;

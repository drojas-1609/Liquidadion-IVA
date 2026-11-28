-- Módulo Comprobantes (A2): filas de una importación del Libro IVA que no entraron.
-- Aditiva: una tabla nueva. No modifica datos existentes.
CREATE TABLE "ImportPendingRow" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "category" VARCHAR(10) NOT NULL,
    "source" VARCHAR(20) NOT NULL,
    "turiva" BOOLEAN NOT NULL DEFAULT false,
    "line" INTEGER NOT NULL,
    "key" TEXT,
    "status" VARCHAR(10) NOT NULL,
    "messages" JSONB NOT NULL,
    "voucherRecord" JSONB NOT NULL,
    "aliquotRecords" JSONB NOT NULL,
    "voucherCode" INTEGER,
    "pointOfSale" INTEGER,
    "number" INTEGER,
    "date" VARCHAR(10),
    "docNumber" VARCHAR(20),
    "name" VARCHAR(200),
    "informedTotal" DECIMAL(18,2),
    "resolution" VARCHAR(12),
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" UUID,
    "invoiceId" TEXT,
    "discardReason" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID,
    CONSTRAINT "ImportPendingRow_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ImportPendingRow_category_check" CHECK ("category" IN ('SALES', 'PURCHASES')),
    CONSTRAINT "ImportPendingRow_source_check" CHECK ("source" IN ('LID_TXT', 'PORTAL_CSV', 'MIS_COMPROBANTES')),
    CONSTRAINT "ImportPendingRow_status_check" CHECK ("status" IN ('ERROR', 'REVIEW')),
    CONSTRAINT "ImportPendingRow_resolution_check" CHECK (
        "resolution" IS NULL
        OR ("resolution" IN ('IMPORTED', 'MANUAL') AND "resolvedAt" IS NOT NULL)
        OR ("resolution" = 'DISCARDED' AND "resolvedAt" IS NOT NULL AND length(btrim(coalesce("discardReason", ''))) > 0)
    )
);
CREATE INDEX "ImportPendingRow_periodId_organizationId_idx" ON "ImportPendingRow"("periodId", "organizationId");
CREATE INDEX "ImportPendingRow_clientId_organizationId_idx" ON "ImportPendingRow"("clientId", "organizationId");
-- Una sola fila abierta por período, libro y comprobante.
CREATE UNIQUE INDEX "ImportPendingRow_open_key" ON "ImportPendingRow"("periodId", "category", "key") WHERE "resolution" IS NULL AND "key" IS NOT NULL;
ALTER TABLE "ImportPendingRow" ADD CONSTRAINT "ImportPendingRow_periodId_organizationId_fkey"
    FOREIGN KEY ("periodId", "organizationId") REFERENCES "Period"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ImportPendingRow" ENABLE ROW LEVEL SECURITY;

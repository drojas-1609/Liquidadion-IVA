-- PRE-01 (etapa 1): corridas de carga del Libro IVA de un período en el
-- borrador del Portal IVA, con el cotejo y la captura de la vista previa. No
-- registra presentaciones. Aditiva: sólo crea ArcaFilingRun.

-- CreateTable
CREATE TABLE "ArcaFilingRun" (
    "id" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "actorProfileId" UUID NOT NULL,
    "contentHash" CHAR(64) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'RUNNING',
    "progress" JSONB NOT NULL DEFAULT '[]',
    "errorCode" VARCHAR(40),
    "lines" JSONB NOT NULL DEFAULT '[]',
    "screenshot" BYTEA,
    "leaseUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArcaFilingRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ArcaFilingRun_periodId_clientId_organizationId_idx" ON "ArcaFilingRun"("periodId", "clientId", "organizationId");

-- CreateIndex
CREATE INDEX "ArcaFilingRun_organizationId_clientId_idx" ON "ArcaFilingRun"("organizationId", "clientId");

-- AddForeignKey
ALTER TABLE "ArcaFilingRun" ADD CONSTRAINT "ArcaFilingRun_periodId_clientId_organizationId_fkey" FOREIGN KEY ("periodId", "clientId", "organizationId") REFERENCES "Period"("id", "clientId", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Estados válidos y una sola carga en curso por cliente.
ALTER TABLE "ArcaFilingRun" ADD CONSTRAINT "ArcaFilingRun_status_check" CHECK ("status" IN ('RUNNING', 'LOADED', 'DIFFERENCES', 'AUTH_REQUIRED', 'FAILED'));
CREATE UNIQUE INDEX "ArcaFilingRun_one_running_per_client" ON "ArcaFilingRun"("organizationId", "clientId") WHERE "status" = 'RUNNING';

-- Sin acceso por la Data API (la app usa la conexión del servidor).
ALTER TABLE "ArcaFilingRun" ENABLE ROW LEVEL SECURITY;

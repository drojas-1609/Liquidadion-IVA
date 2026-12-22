-- EECC E5c: informe del auditor independiente.
-- EeccAuditReport: una fila por ejercicio con lo que decide el auditor (opinión,
-- párrafos, cuentas SIPA, norma de lavado de activos, lugar) y la fecha del
-- informe registrada con la huella del texto.
-- Aditiva: no modifica ni borra datos existentes.

-- CreateTable
CREATE TABLE "EeccAuditReport" (
    "fiscalYearId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "opinion" VARCHAR(20),
    "opinionText" VARCHAR(4000),
    "basisText" VARCHAR(4000),
    "goingConcern" BOOLEAN,
    "emphasisText" VARCHAR(4000),
    "otherMattersText" VARCHAR(4000),
    "otherInfoText" VARCHAR(2000),
    "booksTranscribed" BOOLEAN,
    "booksText" VARCHAR(1000),
    "sipaAccountIds" JSONB NOT NULL DEFAULT '[]',
    "sipaExigible" DECIMAL(18,2),
    "amlNormText" VARCHAR(500),
    "otherLegalText" VARCHAR(2000),
    "place" VARCHAR(150),
    "templateVersion" VARCHAR(20) NOT NULL,
    "reportDate" DATE,
    "issuedAt" TIMESTAMP(3),
    "issuedById" UUID,
    "issuedHash" VARCHAR(64),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" UUID NOT NULL,

    CONSTRAINT "EeccAuditReport_pkey" PRIMARY KEY ("fiscalYearId")
);

-- CreateIndex
CREATE INDEX "EeccAuditReport_clientId_organizationId_idx" ON "EeccAuditReport"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccAuditReport_organizationId_idx" ON "EeccAuditReport"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccAuditReport_fiscalYearId_organizationId_key" ON "EeccAuditReport"("fiscalYearId", "organizationId");

-- AddForeignKey
ALTER TABLE "EeccAuditReport" ADD CONSTRAINT "EeccAuditReport_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccAuditReport" ADD CONSTRAINT "EeccAuditReport_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Acceso sólo por el servidor (igual que el resto de las tablas).
ALTER TABLE "EeccAuditReport" ENABLE ROW LEVEL SECURITY;

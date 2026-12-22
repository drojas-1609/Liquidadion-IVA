-- EECC E5d: checklist de pre-cierre, revisión del Contador y emisión versionada.
-- FiscalYear.eeccIssuedAt: marca de la emisión vigente (bloquea los asientos del
-- ejercicio sin tocar el cierre contable). EeccPreCloseItem: ítems C1–C15 marcados
-- por el Contador. EeccReview: estado REVISADO con la huella de las cifras.
-- EeccIssue: cada versión emitida con su PDF, datos, parámetros y usuario.
-- Aditiva: no modifica ni borra datos existentes.

-- AlterTable
ALTER TABLE "FiscalYear" ADD COLUMN     "eeccIssuedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "EeccPreCloseItem" (
    "fiscalYearId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "code" VARCHAR(4) NOT NULL,
    "state" VARCHAR(10) NOT NULL,
    "justification" VARCHAR(1000),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" UUID NOT NULL,

    CONSTRAINT "EeccPreCloseItem_pkey" PRIMARY KEY ("fiscalYearId","code")
);

-- CreateTable
CREATE TABLE "EeccReview" (
    "fiscalYearId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "reviewedHash" VARCHAR(64) NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL,
    "reviewedById" UUID NOT NULL,

    CONSTRAINT "EeccReview_pkey" PRIMARY KEY ("fiscalYearId")
);

-- CreateTable
CREATE TABLE "EeccIssue" (
    "id" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "contentHash" VARCHAR(64) NOT NULL,
    "pdfSha256" VARCHAR(64) NOT NULL,
    "pdf" BYTEA NOT NULL,
    "data" JSONB NOT NULL,
    "params" JSONB NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "issuedById" UUID NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedById" UUID,
    "revokeReason" VARCHAR(1000),

    CONSTRAINT "EeccIssue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EeccPreCloseItem_clientId_organizationId_idx" ON "EeccPreCloseItem"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccPreCloseItem_organizationId_idx" ON "EeccPreCloseItem"("organizationId");

-- CreateIndex
CREATE INDEX "EeccReview_clientId_organizationId_idx" ON "EeccReview"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccReview_organizationId_idx" ON "EeccReview"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccReview_fiscalYearId_organizationId_key" ON "EeccReview"("fiscalYearId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccIssue_clientId_organizationId_idx" ON "EeccIssue"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccIssue_organizationId_idx" ON "EeccIssue"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccIssue_fiscalYearId_version_key" ON "EeccIssue"("fiscalYearId", "version");

-- AddForeignKey
ALTER TABLE "EeccPreCloseItem" ADD CONSTRAINT "EeccPreCloseItem_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccPreCloseItem" ADD CONSTRAINT "EeccPreCloseItem_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccReview" ADD CONSTRAINT "EeccReview_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccReview" ADD CONSTRAINT "EeccReview_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccIssue" ADD CONSTRAINT "EeccIssue_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccIssue" ADD CONSTRAINT "EeccIssue_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Acceso sólo por el servidor (igual que el resto de las tablas).
ALTER TABLE "EeccPreCloseItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EeccReview" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EeccIssue" ENABLE ROW LEVEL SECURITY;

-- Contabilidad (14/12/2026): reapertura del ejercicio cerrado con aviso al contador firmante.
-- - StudioAuditor.email: correo al que va el aviso (opcional; se exige para reabrir).
-- - FiscalYear.auditorId: contador del estudio que firma el informe del ejercicio
--   (FK compuesta con la organización: no se puede asignar uno de otro estudio).
-- - FiscalYearReopening: una fila por reapertura, con el motivo y el estado del aviso.
-- No modifica filas existentes.
-- AlterTable
ALTER TABLE "FiscalYear" ADD COLUMN     "auditorId" TEXT;

-- AlterTable
ALTER TABLE "StudioAuditor" ADD COLUMN     "email" VARCHAR(254);

-- CreateTable
CREATE TABLE "FiscalYearReopening" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "reopenedById" UUID NOT NULL,
    "reopenedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "auditorId" TEXT NOT NULL,
    "noticeStatus" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    "noticeAttempts" INTEGER NOT NULL DEFAULT 0,
    "noticeSentAt" TIMESTAMP(3),

    CONSTRAINT "FiscalYearReopening_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FiscalYearReopening_fiscalYearId_idx" ON "FiscalYearReopening"("fiscalYearId");

-- CreateIndex
CREATE INDEX "FiscalYearReopening_organizationId_idx" ON "FiscalYearReopening"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "StudioAuditor_id_organizationId_key" ON "StudioAuditor"("id", "organizationId");

-- AddForeignKey
ALTER TABLE "FiscalYear" ADD CONSTRAINT "FiscalYear_auditorId_organizationId_fkey" FOREIGN KEY ("auditorId", "organizationId") REFERENCES "StudioAuditor"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalYearReopening" ADD CONSTRAINT "FiscalYearReopening_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalYearReopening" ADD CONSTRAINT "FiscalYearReopening_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalYearReopening" ADD CONSTRAINT "FiscalYearReopening_auditorId_organizationId_fkey" FOREIGN KEY ("auditorId", "organizationId") REFERENCES "StudioAuditor"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Restricciones de dominio.
ALTER TABLE "StudioAuditor" ADD CONSTRAINT "StudioAuditor_email_check" CHECK ("email" IS NULL OR "email" ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$');
ALTER TABLE "FiscalYearReopening" ADD CONSTRAINT "FiscalYearReopening_noticeStatus_check" CHECK ("noticeStatus" IN ('PENDING', 'SENT', 'NOT_CONFIGURED', 'BLOCKED_RECIPIENT', 'FAILED'));
ALTER TABLE "FiscalYearReopening" ADD CONSTRAINT "FiscalYearReopening_noticeAttempts_check" CHECK ("noticeAttempts" >= 0);
ALTER TABLE "FiscalYearReopening" ADD CONSTRAINT "FiscalYearReopening_reason_check" CHECK (length(btrim("reason")) > 0);

-- Sólo el servidor (rol de servicio) accede; sin políticas para anon/authenticated.
ALTER TABLE "FiscalYearReopening" ENABLE ROW LEVEL SECURITY;

-- EECC · Etapa E4c (18/12/2026): Anexo V y notas.
-- 1) ChartAccount.eeccPartnerId (opcional): vincula una cuenta con la ficha del
--    socio para armar el Anexo V (partes relacionadas) por persona. La FK compuesta
--    impide vincular un socio de otro cliente u organización.
-- 2) EeccNoteText: texto de una nota ajustado por el contador para un ejercicio;
--    sin fila, la nota usa el texto base del modelo vigente.
-- Aditiva: no modifica ni borra datos existentes.

-- AlterTable
ALTER TABLE "ChartAccount" ADD COLUMN     "eeccPartnerId" TEXT;

-- CreateTable
CREATE TABLE "EeccNoteText" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "noteKey" VARCHAR(40) NOT NULL,
    "templateVersion" VARCHAR(20) NOT NULL,
    "body" VARCHAR(20000) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" UUID NOT NULL,

    CONSTRAINT "EeccNoteText_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EeccNoteText_clientId_organizationId_idx" ON "EeccNoteText"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccNoteText_organizationId_idx" ON "EeccNoteText"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccNoteText_fiscalYearId_noteKey_key" ON "EeccNoteText"("fiscalYearId", "noteKey");

-- CreateIndex
CREATE INDEX "ChartAccount_eeccPartnerId_idx" ON "ChartAccount"("eeccPartnerId");

-- AddForeignKey
ALTER TABLE "ChartAccount" ADD CONSTRAINT "ChartAccount_eeccPartnerId_clientId_organizationId_fkey" FOREIGN KEY ("eeccPartnerId", "clientId", "organizationId") REFERENCES "ClientPartner"("id", "clientId", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccNoteText" ADD CONSTRAINT "EeccNoteText_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccNoteText" ADD CONSTRAINT "EeccNoteText_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Acceso sólo por el servidor (igual que el resto de las tablas).
ALTER TABLE "EeccNoteText" ENABLE ROW LEVEL SECURITY;

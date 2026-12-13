-- EECC · Etapa E4b (13/12/2026): clasificación de asientos que elige el contador.
-- Un movimiento del patrimonio neto contra cuentas que no son del patrimonio
-- (dividendos, honorarios, AREA…) no se deduce de las cuentas: el contador elige
-- su renglón del EEPN. En E4c la misma tabla guarda la actividad del flujo de
-- efectivo de los movimientos que no se clasifican solos.
-- Aditiva: una tabla nueva. No modifica datos existentes.

-- CreateTable
CREATE TABLE "EeccEntryClass" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "journalEntryId" TEXT NOT NULL,
    "purpose" VARCHAR(10) NOT NULL,
    "category" VARCHAR(40) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" UUID NOT NULL,

    CONSTRAINT "EeccEntryClass_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EeccEntryClass_clientId_organizationId_idx" ON "EeccEntryClass"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccEntryClass_organizationId_idx" ON "EeccEntryClass"("organizationId");

-- CreateIndex
CREATE INDEX "EeccEntryClass_journalEntryId_idx" ON "EeccEntryClass"("journalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccEntryClass_fiscalYearId_purpose_journalEntryId_key" ON "EeccEntryClass"("fiscalYearId", "purpose", "journalEntryId");

-- AddForeignKey
ALTER TABLE "EeccEntryClass" ADD CONSTRAINT "EeccEntryClass_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccEntryClass" ADD CONSTRAINT "EeccEntryClass_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccEntryClass" ADD CONSTRAINT "EeccEntryClass_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Valores admitidos.
ALTER TABLE "EeccEntryClass" ADD CONSTRAINT "EeccEntryClass_values_check" CHECK (
    "purpose" IN ('EEPN','EFE') AND "category" ~ '^[A-Z][A-Z_]{1,39}$'
);

-- Acceso sólo por el servidor (igual que el resto de las tablas).
ALTER TABLE "EeccEntryClass" ENABLE ROW LEVEL SECURITY;

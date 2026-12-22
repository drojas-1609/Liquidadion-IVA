-- EECC E7a: hoja de correcciones del auditor. EeccAdjustment: cada corrección
-- propone un asiento de ajuste al cierre (PROPOSED → ACCEPTED | REJECTED); al
-- aceptarla se registra en el libro diario con kind AUDIT_ADJUSTMENT. Se agrega
-- ese valor al CHECK de JournalEntry.kind. Aditiva: no modifica ni borra datos.

-- CreateTable
CREATE TABLE "EeccAdjustment" (
    "id" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "description" VARCHAR(300) NOT NULL,
    "lines" JSONB NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "decisionNote" VARCHAR(1000),
    "journalEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" UUID NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "decidedById" UUID,

    CONSTRAINT "EeccAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EeccAdjustment_clientId_organizationId_idx" ON "EeccAdjustment"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccAdjustment_organizationId_idx" ON "EeccAdjustment"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccAdjustment_fiscalYearId_number_key" ON "EeccAdjustment"("fiscalYearId", "number");

-- AddForeignKey
ALTER TABLE "EeccAdjustment" ADD CONSTRAINT "EeccAdjustment_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccAdjustment" ADD CONSTRAINT "EeccAdjustment_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Estados válidos de la corrección.
ALTER TABLE "EeccAdjustment" ADD CONSTRAINT "EeccAdjustment_status_check" CHECK ("status" IN ('PROPOSED', 'ACCEPTED', 'REJECTED'));

-- Clase de asiento de las correcciones aceptadas.
ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('CASH_INVOICE', 'VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK', 'CARD_STATEMENT', 'OPENING', 'AXI', 'DEPRECIATION', 'INVENTORY', 'INVESTMENT', 'MANUAL', 'AUDIT_ADJUSTMENT'));

-- Sin acceso por la Data API (la app usa la conexión del servidor).
ALTER TABLE "EeccAdjustment" ENABLE ROW LEVEL SECURITY;

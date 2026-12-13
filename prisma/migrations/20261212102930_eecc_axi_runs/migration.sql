-- EECC · Etapa E2b (12/12/2026): ajuste por inflación (AXI) del ejercicio.
-- Papel de trabajo y asiento propuesto (borrador en el libro ajustado) por
-- ejercicio, y tolerancia del RECPAM por ejercicio (por defecto $1).
-- Aditiva: una tabla nueva, una columna con valor por defecto y el tipo de
-- asiento AXI. No modifica datos existentes.

-- AlterTable
ALTER TABLE "FiscalYear" ADD COLUMN     "recpamTolerance" DECIMAL(15,2) NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "EeccAxiRun" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'PROPOSED',
    "fingerprint" VARCHAR(64) NOT NULL,
    "closeMonth" VARCHAR(7) NOT NULL,
    "blocked" BOOLEAN NOT NULL,
    "paper" JSONB NOT NULL,
    "recpamAccountId" TEXT,
    "recpamResidual" DECIMAL(15,2) NOT NULL,
    "recpamByMonetary" DECIMAL(15,2) NOT NULL,
    "recpamDifference" DECIMAL(15,2) NOT NULL,
    "tolerance" DECIMAL(15,2) NOT NULL,
    "justification" VARCHAR(2000),
    "justifiedAt" TIMESTAMP(3),
    "justifiedById" UUID,
    "entryId" TEXT,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "computedById" UUID NOT NULL,
    "postedAt" TIMESTAMP(3),
    "postedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EeccAxiRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EeccAxiRun_fiscalYearId_key" ON "EeccAxiRun"("fiscalYearId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccAxiRun_entryId_key" ON "EeccAxiRun"("entryId");

-- CreateIndex
CREATE INDEX "EeccAxiRun_organizationId_idx" ON "EeccAxiRun"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccAxiRun_fiscalYearId_organizationId_key" ON "EeccAxiRun"("fiscalYearId", "organizationId");

-- AddForeignKey
ALTER TABLE "EeccAxiRun" ADD CONSTRAINT "EeccAxiRun_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccAxiRun" ADD CONSTRAINT "EeccAxiRun_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Valores admitidos.
ALTER TABLE "FiscalYear" ADD CONSTRAINT "FiscalYear_recpamTolerance_check" CHECK ("recpamTolerance" >= 0);
ALTER TABLE "EeccAxiRun" ADD CONSTRAINT "EeccAxiRun_values_check" CHECK (
    "status" IN ('PROPOSED','POSTED') AND "fingerprint" ~ '^[0-9a-f]{64}$'
    AND "closeMonth" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "tolerance" >= 0
    AND (("status" = 'POSTED') = ("postedAt" IS NOT NULL))
    AND (("postedAt" IS NULL) = ("postedById" IS NULL))
    AND (("justification" IS NULL) = ("justifiedAt" IS NULL))
    AND (("justifiedAt" IS NULL) = ("justifiedById" IS NULL))
);

-- Asiento de ajuste por inflación.
ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK', 'CARD_STATEMENT', 'OPENING', 'AXI'));

-- Acceso sólo por el servidor (igual que el resto de las tablas).
ALTER TABLE "EeccAxiRun" ENABLE ROW LEVEL SECURITY;

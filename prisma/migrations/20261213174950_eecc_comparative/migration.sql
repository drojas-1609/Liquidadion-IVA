-- EECC · Etapa E4a (13/12/2026): comparativo del ejercicio anterior.
-- Cuando el ejercicio anterior no se llevó en la app, sus cifras se leen del PDF
-- de los EECC presentados (o se cargan a mano) y el contador las confirma antes
-- de usarlas en los estados.
-- Aditiva: una tabla nueva. No modifica datos existentes.

-- CreateTable
CREATE TABLE "EeccComparative" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fiscalYearId" TEXT NOT NULL,
    "source" VARCHAR(10) NOT NULL,
    "sourceName" VARCHAR(200),
    "sourceSha256" VARCHAR(64),
    "priorEndDate" DATE NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
    "lines" JSONB NOT NULL,
    "reading" JSONB,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedById" UUID NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "confirmedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EeccComparative_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EeccComparative_fiscalYearId_key" ON "EeccComparative"("fiscalYearId");

-- CreateIndex
CREATE INDEX "EeccComparative_clientId_organizationId_idx" ON "EeccComparative"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccComparative_organizationId_idx" ON "EeccComparative"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccComparative_fiscalYearId_organizationId_key" ON "EeccComparative"("fiscalYearId", "organizationId");

-- AddForeignKey
ALTER TABLE "EeccComparative" ADD CONSTRAINT "EeccComparative_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccComparative" ADD CONSTRAINT "EeccComparative_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Valores admitidos.
ALTER TABLE "EeccComparative" ADD CONSTRAINT "EeccComparative_values_check" CHECK (
    "source" IN ('PDF','MANUAL') AND "status" IN ('DRAFT','CONFIRMED')
    AND jsonb_typeof("lines") = 'array'
    AND ("sourceSha256" IS NULL OR "sourceSha256" ~ '^[0-9a-f]{64}$')
    AND (("source" = 'PDF') = ("sourceSha256" IS NOT NULL))
    AND (("source" = 'PDF') = ("sourceName" IS NOT NULL))
    AND ("sourceName" IS NULL OR length(btrim("sourceName")) > 0)
    AND (("status" = 'CONFIRMED') = ("confirmedAt" IS NOT NULL))
    AND (("confirmedAt" IS NULL) = ("confirmedById" IS NULL))
);

-- Acceso sólo por el servidor (igual que el resto de las tablas).
ALTER TABLE "EeccComparative" ENABLE ROW LEVEL SECURITY;

-- EECC E5b: Memoria del órgano de administración.
-- EeccMemoria: una fila por ejercicio con los textos que completa la administración,
-- la decisión del contador sobre los arts. 94 inc. 5 y 206 de la Ley 19.550 y la
-- aprobación (fecha, lugar, usuario y huella del texto aprobado).
-- Aditiva: no modifica ni borra datos existentes.

-- CreateTable
CREATE TABLE "EeccMemoria" (
    "fiscalYearId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "activityContext" VARCHAR(4000),
    "situationComments" VARCHAR(4000),
    "debtRegularization" VARCHAR(2000),
    "outlook" VARCHAR(4000),
    "lgsPosition" VARCHAR(2000),
    "lgsNoteInEecc" BOOLEAN,
    "resultProposal" VARCHAR(2000),
    "feesProposal" VARCHAR(1000),
    "closingText" VARCHAR(1000),
    "place" VARCHAR(150),
    "templateVersion" VARCHAR(20) NOT NULL,
    "approvedOn" DATE,
    "approvedAt" TIMESTAMP(3),
    "approvedById" UUID,
    "approvedHash" VARCHAR(64),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" UUID NOT NULL,

    CONSTRAINT "EeccMemoria_pkey" PRIMARY KEY ("fiscalYearId")
);

-- CreateIndex
CREATE INDEX "EeccMemoria_clientId_organizationId_idx" ON "EeccMemoria"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "EeccMemoria_organizationId_idx" ON "EeccMemoria"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EeccMemoria_fiscalYearId_organizationId_key" ON "EeccMemoria"("fiscalYearId", "organizationId");

-- AddForeignKey
ALTER TABLE "EeccMemoria" ADD CONSTRAINT "EeccMemoria_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EeccMemoria" ADD CONSTRAINT "EeccMemoria_fiscalYearId_organizationId_fkey" FOREIGN KEY ("fiscalYearId", "organizationId") REFERENCES "FiscalYear"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Acceso sólo por el servidor (igual que el resto de las tablas).
ALTER TABLE "EeccMemoria" ENABLE ROW LEVEL SECURITY;

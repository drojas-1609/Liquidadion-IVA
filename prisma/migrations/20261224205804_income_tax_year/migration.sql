-- Decisiones del estudio para Ganancias de personas humanas, por cliente y año (PRE-62). No toca datos existentes.

-- CreateTable
CREATE TABLE "ClientIncomeTaxYear" (
    "clientId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "updatedById" UUID NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientIncomeTaxYear_pkey" PRIMARY KEY ("clientId","year")
);

-- CreateIndex
CREATE INDEX "ClientIncomeTaxYear_organizationId_idx" ON "ClientIncomeTaxYear"("organizationId");

-- AddForeignKey
ALTER TABLE "ClientIncomeTaxYear" ADD CONSTRAINT "ClientIncomeTaxYear_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Sin acceso por la Data API (la app usa la conexión del servidor).
ALTER TABLE "ClientIncomeTaxYear" ENABLE ROW LEVEL SECURITY;

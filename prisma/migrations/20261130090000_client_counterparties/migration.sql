-- Módulo Comprobantes: ficha de proveedores y clientes del cliente.
-- Aditiva: una tabla nueva. No modifica datos existentes.
CREATE TABLE "ClientCounterparty" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "docType" INTEGER NOT NULL,
    "docNumber" VARCHAR(20) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "vatConditionCode" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" UUID,
    CONSTRAINT "ClientCounterparty_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientCounterparty_name_check" CHECK (length(btrim("name")) > 0),
    CONSTRAINT "ClientCounterparty_vatConditionCode_check" CHECK ("vatConditionCode" IS NULL OR "vatConditionCode" IN (1, 4, 5, 6, 7, 8, 9, 10, 13, 15, 16))
);
CREATE UNIQUE INDEX "ClientCounterparty_clientId_docType_docNumber_key" ON "ClientCounterparty"("clientId", "docType", "docNumber");
CREATE INDEX "ClientCounterparty_organizationId_idx" ON "ClientCounterparty"("organizationId");
ALTER TABLE "ClientCounterparty" ADD CONSTRAINT "ClientCounterparty_clientId_organizationId_fkey"
    FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientCounterparty" ENABLE ROW LEVEL SECURITY;

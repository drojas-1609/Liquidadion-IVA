-- Sugerencia de cuentas sin IA externa (decisión del estudio 29/11/2026).
-- 1) Actividades de ARCA guardadas en la ficha del proveedor o cliente.
-- 2) Reglas del cliente: actividad (código o prefijo) → cuenta del plan.
-- Aditiva: no modifica ni borra datos existentes.

ALTER TABLE "ClientCounterparty" ADD COLUMN "arcaActivities" JSONB;

CREATE TABLE "ClientAccountRule" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "category" VARCHAR(10) NOT NULL,
    "activityPrefix" VARCHAR(6) NOT NULL,
    "field" VARCHAR(12) NOT NULL,
    "accountCode" VARCHAR(20) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID,
    CONSTRAINT "ClientAccountRule_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientAccountRule_category_check" CHECK ("category" IN ('SALES', 'PURCHASES')),
    CONSTRAINT "ClientAccountRule_field_check" CHECK ("field" IN ('IMPUTATION', 'COUNTERPART')),
    CONSTRAINT "ClientAccountRule_prefix_check" CHECK ("activityPrefix" ~ '^[0-9]{2,6}$'),
    CONSTRAINT "ClientAccountRule_imputation_check" CHECK ("field" <> 'IMPUTATION' OR "category" = 'PURCHASES')
);
CREATE UNIQUE INDEX "ClientAccountRule_clientId_category_activityPrefix_field_key" ON "ClientAccountRule"("clientId", "category", "activityPrefix", "field");
CREATE INDEX "ClientAccountRule_organizationId_idx" ON "ClientAccountRule"("organizationId");
ALTER TABLE "ClientAccountRule" ADD CONSTRAINT "ClientAccountRule_clientId_organizationId_fkey"
    FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientAccountRule" ENABLE ROW LEVEL SECURITY;

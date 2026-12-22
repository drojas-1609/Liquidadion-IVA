-- IIBB: modo de base por actividad (criterio del estudio con fundamento obligatorio).
-- TAXED_ONLY = la base es sólo lo gravado de las ventas (p. ej. comisión discriminada,
-- Santa Cruz, Código Fiscal arts. 181 y 186 inc. 3). Aditiva: una tabla nueva, sin cambios de datos.
CREATE TABLE "ClientIibbBaseMode" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "activityCode" VARCHAR(12) NOT NULL,
    "mode" VARCHAR(12) NOT NULL,
    "basis" VARCHAR(300) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientIibbBaseMode_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientIibbBaseMode_mode_check" CHECK ("mode" IN ('TAXED_ONLY')),
    CONSTRAINT "ClientIibbBaseMode_basis_check" CHECK (length(btrim("basis")) > 0)
);

-- CreateIndex
CREATE INDEX "ClientIibbBaseMode_organizationId_idx" ON "ClientIibbBaseMode"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientIibbBaseMode_clientId_activityCode_key" ON "ClientIibbBaseMode"("clientId", "activityCode");

-- AddForeignKey
ALTER TABLE "ClientIibbBaseMode" ADD CONSTRAINT "ClientIibbBaseMode_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClientIibbBaseMode" ENABLE ROW LEVEL SECURITY;

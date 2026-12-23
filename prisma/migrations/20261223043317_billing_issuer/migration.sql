-- Alta de clientes como emisores de comprobantes, por servicio de ARCA. Aditiva: sólo crea BillingIssuer.

-- CreateTable
CREATE TABLE "BillingIssuer" (
    "clientId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "service" VARCHAR(5) NOT NULL,
    "targetCuit" CHAR(11) NOT NULL,
    "representativeCuit" CHAR(11) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "points" INTEGER[],
    "point" INTEGER,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "checkedById" UUID NOT NULL,

    CONSTRAINT "BillingIssuer_pkey" PRIMARY KEY ("clientId","service")
);

-- CreateIndex
CREATE INDEX "BillingIssuer_clientId_organizationId_idx" ON "BillingIssuer"("clientId", "organizationId");

-- AddForeignKey
ALTER TABLE "BillingIssuer" ADD CONSTRAINT "BillingIssuer_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Valores válidos.
ALTER TABLE "BillingIssuer" ADD CONSTRAINT "BillingIssuer_service_check" CHECK ("service" IN ('WSFE', 'WSFEX'));
ALTER TABLE "BillingIssuer" ADD CONSTRAINT "BillingIssuer_status_check" CHECK ("status" IN ('OK', 'NO_POINTS', 'NOT_DELEGATED'));

-- El punto elegido tiene que estar entre los que informó ARCA.
ALTER TABLE "BillingIssuer" ADD CONSTRAINT "BillingIssuer_point_check" CHECK ("point" IS NULL OR ("status" = 'OK' AND "point" = ANY ("points")));

-- Sin acceso por la Data API (la app usa la conexión del servidor).
ALTER TABLE "BillingIssuer" ENABLE ROW LEVEL SECURITY;

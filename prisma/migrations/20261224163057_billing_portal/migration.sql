-- Acceso del cliente para emitir sus comprobantes (PRE-53). No toca datos existentes.

-- AlterTable
ALTER TABLE "BillingAccess" ADD COLUMN     "email" VARCHAR(254);

-- CreateTable
CREATE TABLE "BillingInvitation" (
    "clientId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "authUserId" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),
    "createdById" UUID NOT NULL,

    CONSTRAINT "BillingInvitation_pkey" PRIMARY KEY ("clientId")
);

-- CreateIndex
CREATE UNIQUE INDEX "BillingInvitation_email_key" ON "BillingInvitation"("email");

-- AddForeignKey
ALTER TABLE "BillingInvitation" ADD CONSTRAINT "BillingInvitation_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Un solo acceso activo por cliente.
CREATE UNIQUE INDEX "BillingAccess_active_key" ON "BillingAccess"("clientId") WHERE "active";

-- Varios clientes pueden tener la emisión activada.
DROP INDEX "BillingIssuer_enabled_key";

-- Sin acceso por la Data API (la app usa la conexión del servidor).
ALTER TABLE "BillingInvitation" ENABLE ROW LEVEL SECURITY;

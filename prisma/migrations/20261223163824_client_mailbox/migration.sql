-- Gmail del cliente, vinculado por él mismo, y envío de comprobantes (PRE-40). Aditiva: no toca datos existentes.

-- CreateTable
CREATE TABLE "ClientMailbox" (
    "clientId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "email" VARCHAR(254),
    "tokenSealed" TEXT,
    "connectedAt" TIMESTAMP(3),
    "inviteHash" CHAR(64),
    "inviteExpiresAt" TIMESTAMP(3),
    "createdById" UUID NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientMailbox_pkey" PRIMARY KEY ("clientId","organizationId")
);

-- CreateTable
CREATE TABLE "VoucherEmail" (
    "id" UUID NOT NULL,
    "voucherId" UUID NOT NULL,
    "sender" VARCHAR(254) NOT NULL,
    "recipient" VARCHAR(254) NOT NULL,
    "status" VARCHAR(7) NOT NULL DEFAULT 'SENDING',
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoucherEmail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClientMailbox_inviteHash_key" ON "ClientMailbox"("inviteHash");

-- CreateIndex
CREATE INDEX "VoucherEmail_voucherId_createdAt_idx" ON "VoucherEmail"("voucherId", "createdAt");

-- AddForeignKey
ALTER TABLE "ClientMailbox" ADD CONSTRAINT "ClientMailbox_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherEmail" ADD CONSTRAINT "VoucherEmail_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "IssuedVoucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Vinculado si y sólo si hay token, dirección y fecha; todo enlace vence.
ALTER TABLE "ClientMailbox" ADD CONSTRAINT "ClientMailbox_connected_check" CHECK (("tokenSealed" IS NULL) = ("email" IS NULL) AND ("tokenSealed" IS NULL) = ("connectedAt" IS NULL));
ALTER TABLE "ClientMailbox" ADD CONSTRAINT "ClientMailbox_invite_check" CHECK (("inviteHash" IS NULL) = ("inviteExpiresAt" IS NULL));
ALTER TABLE "VoucherEmail" ADD CONSTRAINT "VoucherEmail_status_check" CHECK ("status" IN ('SENDING', 'SENT', 'FAILED'));

-- Sin acceso por la Data API (la app usa la conexión del servidor).
ALTER TABLE "ClientMailbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "VoucherEmail" ENABLE ROW LEVEL SECURITY;

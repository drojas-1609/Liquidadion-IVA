-- Un pago de IVA o IIBB se puede vincular a su deuda sin comprobante (PRE-54). No toca datos existentes.

-- AlterTable
ALTER TABLE "PaymentReceipt" ALTER COLUMN "backupId" DROP NOT NULL;

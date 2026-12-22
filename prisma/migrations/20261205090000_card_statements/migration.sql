-- Pagos y conciliación (fase 3): resúmenes de tarjetas de crédito.
-- Una tarjeta es una cuenta financiera más (tipo CARD) y su resumen se guarda
-- como un extracto: cada consumo, cuota, impuesto o devolución es un movimiento
-- con su importe en dólares, la fecha de origen y la cuota k/N (las compras en
-- cuotas se registran por el total al inicio: decisión del estudio 30/11/2026).
-- Aditiva: columnas nullable y CHECK ampliados. No modifica datos existentes.

ALTER TABLE "FinancialAccount" DROP CONSTRAINT "FinancialAccount_kind_check";
ALTER TABLE "FinancialAccount" ADD CONSTRAINT "FinancialAccount_kind_check" CHECK ("kind" IN ('BANK', 'WALLET', 'CARD'));
ALTER TABLE "FinancialAccount" DROP CONSTRAINT "FinancialAccount_format_check";
ALTER TABLE "FinancialAccount" ADD CONSTRAINT "FinancialAccount_format_check" CHECK ("format" IN ('BNA', 'GALICIA', 'SANTANDER', 'MERCADOPAGO', 'CARD_SANTANDER', 'CARD_GALICIA', 'CARD_BNA_MC', 'CARD_BNA_VISA'));

ALTER TABLE "BankStatement" ADD COLUMN "dueDate" DATE;
ALTER TABLE "BankStatement" ADD COLUMN "usdOpening" DECIMAL(15,2);
ALTER TABLE "BankStatement" ADD COLUMN "usdClosing" DECIMAL(15,2);
ALTER TABLE "BankStatement" ADD COLUMN "exchangeRate" DECIMAL(12,4);
ALTER TABLE "BankStatement" ADD CONSTRAINT "BankStatement_card_check" CHECK ("exchangeRate" IS NULL OR "exchangeRate" > 0);

ALTER TABLE "BankMovement" ADD COLUMN "usdAmount" DECIMAL(15,2);
ALTER TABLE "BankMovement" ADD COLUMN "originDate" DATE;
ALTER TABLE "BankMovement" ADD COLUMN "installmentNo" INTEGER;
ALTER TABLE "BankMovement" ADD COLUMN "installmentOf" INTEGER;
ALTER TABLE "BankMovement" ADD COLUMN "installmentKey" VARCHAR(160);
ALTER TABLE "BankMovement" ADD COLUMN "itemKind" VARCHAR(12);

-- Un consumo sólo en dólares tiene importe en pesos 0.
ALTER TABLE "BankMovement" DROP CONSTRAINT "BankMovement_state_check";
ALTER TABLE "BankMovement" ADD CONSTRAINT "BankMovement_state_check" CHECK (
    "status" IN ('PENDING', 'SUGGESTED', 'CONFIRMED')
    AND ("target" IS NULL OR "target" IN ('COUNTERPARTY', 'ACCOUNT', 'OWN_TRANSFER'))
    AND ("matchSource" IS NULL OR "matchSource" IN ('RULE', 'CUIT', 'NAME', 'DEFAULT', 'MANUAL', 'OWN'))
    AND ("status" = 'PENDING' OR "target" IS NOT NULL)
    AND ("target" IS DISTINCT FROM 'COUNTERPARTY' OR "counterpartyId" IS NOT NULL)
    AND ("target" IS DISTINCT FROM 'ACCOUNT' OR "accountCode" IS NOT NULL)
    AND ("amount" <> 0 OR COALESCE("usdAmount", 0) <> 0) AND "fingerprint" ~ '^[0-9a-f]{64}$'
);
ALTER TABLE "BankMovement" ADD CONSTRAINT "BankMovement_card_check" CHECK (
    ("itemKind" IS NULL OR "itemKind" IN ('PURCHASE', 'INSTALLMENT', 'TAX', 'CREDIT'))
    AND (("installmentNo" IS NULL AND "installmentOf" IS NULL AND "installmentKey" IS NULL)
      OR ("installmentNo" BETWEEN 1 AND "installmentOf" AND "installmentOf" <= 99 AND "installmentKey" IS NOT NULL))
);
CREATE INDEX "BankMovement_financialAccountId_installmentKey_idx" ON "BankMovement"("financialAccountId", "installmentKey");

-- Libro diario: asiento de cada resumen de tarjeta.
ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK', 'CARD_STATEMENT'));

ALTER TABLE "FinancialAccount"
  ADD COLUMN "bankKey" VARCHAR(22),
  ADD COLUMN "accountType" VARCHAR(10),
  ADD COLUMN "currency" VARCHAR(3),
  ADD CONSTRAINT "financial_link_fields" CHECK (
    ("bankKey" IS NULL AND "accountType" IS NULL AND "currency" IS NULL)
    OR ("bankKey" IS NOT NULL AND "accountType" IS NOT NULL AND "currency" IS NOT NULL
      AND "bankKey" ~ '^[0-9]{22}$' AND "currency" IN ('ARS','USD')
      AND (("kind"='BANK' AND "accountType" IN ('CA','CC')) OR ("kind"='WALLET' AND "accountType"='WALLET')))
  );
CREATE UNIQUE INDEX "FinancialAccount_clientId_bankKey_key" ON "FinancialAccount"("clientId","bankKey");

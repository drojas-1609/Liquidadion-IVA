-- Módulo Pagos y conciliación (fase 1): cuentas bancarias y billeteras del
-- cliente, extractos cargados, sus movimientos con la imputación (ficha, cuenta
-- o transferencia propia) y reglas aprendidas. Además, la contraparte en las
-- líneas del libro diario (pagos y cobros por ficha).
-- Aditiva: tablas nuevas y una columna nullable. No modifica datos existentes.

ALTER TABLE "JournalLine" ADD COLUMN     "counterpartyId" TEXT;

CREATE TABLE "FinancialAccount" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "format" VARCHAR(20) NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "accountRef" VARCHAR(30) NOT NULL,
    "chartAccountCode" VARCHAR(20) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID,

    CONSTRAINT "FinancialAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BankStatement" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "financialAccountId" TEXT NOT NULL,
    "format" VARCHAR(20) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "dateFrom" DATE NOT NULL,
    "dateTo" DATE NOT NULL,
    "opening" DECIMAL(15,2) NOT NULL,
    "closing" DECIMAL(15,2) NOT NULL,
    "inflows" DECIMAL(15,2) NOT NULL,
    "outflows" DECIMAL(15,2) NOT NULL,
    "movementCount" INTEGER NOT NULL,
    "newMovementCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" UUID,

    CONSTRAINT "BankStatement_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BankMovement" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "financialAccountId" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "seq" INTEGER NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "reference" VARCHAR(40),
    "amount" DECIMAL(15,2) NOT NULL,
    "balance" DECIMAL(15,2) NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
    "target" VARCHAR(15),
    "counterpartyId" TEXT,
    "accountCode" VARCHAR(20),
    "matchSource" VARCHAR(10),
    "ruleId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" UUID,

    CONSTRAINT "BankMovement_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MovementRule" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "financialAccountId" TEXT,
    "direction" VARCHAR(3) NOT NULL,
    "pattern" VARCHAR(120) NOT NULL,
    "target" VARCHAR(15) NOT NULL,
    "counterpartyId" TEXT,
    "accountCode" VARCHAR(20),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID,

    CONSTRAINT "MovementRule_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "FinancialAccount_organizationId_idx" ON "FinancialAccount"("organizationId");

CREATE UNIQUE INDEX "FinancialAccount_clientId_format_accountRef_key" ON "FinancialAccount"("clientId", "format", "accountRef");

CREATE UNIQUE INDEX "FinancialAccount_id_organizationId_key" ON "FinancialAccount"("id", "organizationId");

CREATE INDEX "BankStatement_financialAccountId_dateFrom_idx" ON "BankStatement"("financialAccountId", "dateFrom");

CREATE INDEX "BankStatement_organizationId_idx" ON "BankStatement"("organizationId");

CREATE UNIQUE INDEX "BankStatement_clientId_sha256_key" ON "BankStatement"("clientId", "sha256");

CREATE INDEX "BankMovement_financialAccountId_date_idx" ON "BankMovement"("financialAccountId", "date");

CREATE INDEX "BankMovement_statementId_idx" ON "BankMovement"("statementId");

CREATE INDEX "BankMovement_counterpartyId_idx" ON "BankMovement"("counterpartyId");

CREATE INDEX "BankMovement_organizationId_idx" ON "BankMovement"("organizationId");

-- CreateIndex
CREATE INDEX "BankMovement_clientId_status_idx" ON "BankMovement"("clientId", "status");

-- CreateIndex
CREATE INDEX "BankMovement_ruleId_idx" ON "BankMovement"("ruleId");

CREATE UNIQUE INDEX "BankMovement_financialAccountId_fingerprint_key" ON "BankMovement"("financialAccountId", "fingerprint");

CREATE INDEX "MovementRule_organizationId_idx" ON "MovementRule"("organizationId");

-- CreateIndex
CREATE INDEX "MovementRule_financialAccountId_idx" ON "MovementRule"("financialAccountId");

-- CreateIndex
CREATE INDEX "MovementRule_counterpartyId_idx" ON "MovementRule"("counterpartyId");

CREATE UNIQUE INDEX "MovementRule_clientId_direction_pattern_key" ON "MovementRule"("clientId", "direction", "pattern");

CREATE INDEX "JournalLine_counterpartyId_idx" ON "JournalLine"("counterpartyId");

ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_counterpartyId_fkey" FOREIGN KEY ("counterpartyId") REFERENCES "ClientCounterparty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "FinancialAccount" ADD CONSTRAINT "FinancialAccount_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BankStatement" ADD CONSTRAINT "BankStatement_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BankStatement" ADD CONSTRAINT "BankStatement_financialAccountId_organizationId_fkey" FOREIGN KEY ("financialAccountId", "organizationId") REFERENCES "FinancialAccount"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BankMovement" ADD CONSTRAINT "BankMovement_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BankMovement" ADD CONSTRAINT "BankMovement_financialAccountId_organizationId_fkey" FOREIGN KEY ("financialAccountId", "organizationId") REFERENCES "FinancialAccount"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BankMovement" ADD CONSTRAINT "BankMovement_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "BankStatement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BankMovement" ADD CONSTRAINT "BankMovement_counterpartyId_fkey" FOREIGN KEY ("counterpartyId") REFERENCES "ClientCounterparty"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "BankMovement" ADD CONSTRAINT "BankMovement_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "MovementRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "MovementRule" ADD CONSTRAINT "MovementRule_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MovementRule" ADD CONSTRAINT "MovementRule_financialAccountId_fkey" FOREIGN KEY ("financialAccountId") REFERENCES "FinancialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MovementRule" ADD CONSTRAINT "MovementRule_counterpartyId_fkey" FOREIGN KEY ("counterpartyId") REFERENCES "ClientCounterparty"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Valores admitidos (la API valida lo mismo).
ALTER TABLE "FinancialAccount" ADD CONSTRAINT "FinancialAccount_kind_check" CHECK ("kind" IN ('BANK', 'WALLET'));
ALTER TABLE "FinancialAccount" ADD CONSTRAINT "FinancialAccount_format_check" CHECK ("format" IN ('BNA', 'GALICIA', 'SANTANDER', 'MERCADOPAGO'));
ALTER TABLE "FinancialAccount" ADD CONSTRAINT "FinancialAccount_accountRef_check" CHECK ("accountRef" ~ '^[0-9]{6,30}$');
ALTER TABLE "BankStatement" ADD CONSTRAINT "BankStatement_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$' AND "dateFrom" <= "dateTo" AND "movementCount" >= 0 AND "newMovementCount" BETWEEN 0 AND "movementCount");
ALTER TABLE "BankMovement" ADD CONSTRAINT "BankMovement_state_check" CHECK (
    "status" IN ('PENDING', 'SUGGESTED', 'CONFIRMED')
    AND ("target" IS NULL OR "target" IN ('COUNTERPARTY', 'ACCOUNT', 'OWN_TRANSFER'))
    AND ("matchSource" IS NULL OR "matchSource" IN ('RULE', 'CUIT', 'NAME', 'DEFAULT', 'MANUAL', 'OWN'))
    AND ("status" = 'PENDING' OR "target" IS NOT NULL)
    AND ("target" IS DISTINCT FROM 'COUNTERPARTY' OR "counterpartyId" IS NOT NULL)
    AND ("target" IS DISTINCT FROM 'ACCOUNT' OR "accountCode" IS NOT NULL)
    AND "amount" <> 0 AND "fingerprint" ~ '^[0-9a-f]{64}$'
);
ALTER TABLE "MovementRule" ADD CONSTRAINT "MovementRule_state_check" CHECK (
    "direction" IN ('IN', 'OUT', 'ANY')
    AND length(btrim("pattern")) >= 3
    AND (("target" = 'COUNTERPARTY' AND "counterpartyId" IS NOT NULL)
      OR ("target" = 'ACCOUNT' AND "accountCode" IS NOT NULL)
      OR "target" = 'OWN_TRANSFER')
);

-- Libro diario: asiento mensual de cuentas bancarias y billeteras.
ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT'));

-- Tablas sólo del servidor (Prisma, rol propietario): RLS sin políticas.
ALTER TABLE "FinancialAccount" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "BankStatement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "BankMovement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MovementRule" ENABLE ROW LEVEL SECURITY;

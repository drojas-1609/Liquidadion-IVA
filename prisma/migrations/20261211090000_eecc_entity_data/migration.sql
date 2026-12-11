-- EECC · Etapa E1 (11/12/2026): datos societarios y atributos de exposición.
-- Fuente: especificación del módulo de EECC v1.2 (área Auditoría y Estados
-- Contables), secciones 2 y 3.
--  · ChartAccount: atributos EECC de cada cuenta (rubro, corriente, monetaria,
--    renglón del ER, función y naturaleza del gasto, anexo, flujo de efectivo,
--    parte relacionada). NULL = sin definir.
--  · FiscalYear: N° de ejercicio, clasificación del ente (EP/EM) y estado.
--  · Datos societarios del cliente, socios, administradores, actas, capital,
--    aportes irrevocables y préstamos de socios; contadores del estudio.
-- Aditiva: columnas nullable o con valor por defecto y tablas nuevas. No
-- modifica datos existentes.

-- AlterTable
ALTER TABLE "ChartAccount" ADD COLUMN     "eeccAnnex" VARCHAR(3),
ADD COLUMN     "eeccCashFlow" VARCHAR(20),
ADD COLUMN     "eeccErGroup" VARCHAR(30),
ADD COLUMN     "eeccEspGroup" VARCHAR(30),
ADD COLUMN     "eeccExpenseFunction" VARCHAR(15),
ADD COLUMN     "eeccExpenseNature" VARCHAR(20),
ADD COLUMN     "eeccMonetary" BOOLEAN,
ADD COLUMN     "eeccRelatedParty" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "eeccTermClass" VARCHAR(15);

-- AlterTable
ALTER TABLE "FiscalYear" ADD COLUMN     "entitySize" VARCHAR(10),
ADD COLUMN     "entitySizeBasis" VARCHAR(1000),
ADD COLUMN     "number" INTEGER,
ADD COLUMN     "status" VARCHAR(10) NOT NULL DEFAULT 'OPEN';

-- CreateTable
CREATE TABLE "ClientCorporate" (
    "clientId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "legalForm" VARCHAR(20),
    "nonProfit" BOOLEAN NOT NULL DEFAULT false,
    "legalName" VARCHAR(200),
    "legalAddress" VARCHAR(200),
    "legalLocality" VARCHAR(100),
    "legalProvince" VARCHAR(100),
    "mainActivity" VARCHAR(300),
    "secondaryActivities" VARCHAR(600),
    "statuteRegisteredOn" DATE,
    "registryReference" VARCHAR(200),
    "registryCorrelative" VARCHAR(100),
    "noAmendments" BOOLEAN NOT NULL DEFAULT false,
    "lastAmendmentOn" DATE,
    "lastAmendmentReference" VARCHAR(200),
    "duration" VARCHAR(100),
    "controlBody" VARCHAR(150),
    "jurisdiction" VARCHAR(20),
    "fiscalCloseDay" INTEGER,
    "fiscalCloseMonth" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" UUID,

    CONSTRAINT "ClientCorporate_pkey" PRIMARY KEY ("clientId")
);

-- CreateTable
CREATE TABLE "ClientPartner" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fullName" VARCHAR(150) NOT NULL,
    "cuit" VARCHAR(13) NOT NULL,
    "sharePercent" DECIMAL(7,4),
    "relatedParty" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientPartner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientOfficer" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fullName" VARCHAR(150) NOT NULL,
    "cuit" VARCHAR(13) NOT NULL,
    "position" VARCHAR(80) NOT NULL,
    "mandateFrom" DATE,
    "mandateTo" DATE,
    "signsStatements" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientOfficer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientMinute" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "heldOn" DATE NOT NULL,
    "topics" VARCHAR(1000) NOT NULL,
    "resolutions" VARCHAR(4000),
    "documentUrl" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientMinute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientCapitalEvent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "kind" VARCHAR(15) NOT NULL,
    "date" DATE NOT NULL,
    "shareClass" VARCHAR(60) NOT NULL,
    "quantity" DECIMAL(18,0) NOT NULL,
    "nominalValue" DECIMAL(15,4) NOT NULL,
    "subscribedAmount" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "paidInAmount" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "minuteId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientCapitalEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientContribution" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "integratedOn" DATE NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "medium" VARCHAR(10) NOT NULL,
    "agreementOn" DATE,
    "agreementUrl" VARCHAR(500),
    "approvalMinuteId" TEXT,
    "conversionTerms" VARCHAR(2000),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientContribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientPartnerLoan" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "direction" VARCHAR(10) NOT NULL,
    "interestRate" VARCHAR(100),
    "term" VARCHAR(200),
    "nonDemandAgreementOn" DATE,
    "agreementUrl" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientPartnerLoan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudioAuditor" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "fullName" VARCHAR(150) NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "registration" VARCHAR(150) NOT NULL,
    "cuit" VARCHAR(13) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudioAuditor_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClientCorporate_organizationId_idx" ON "ClientCorporate"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientCorporate_clientId_organizationId_key" ON "ClientCorporate"("clientId", "organizationId");

-- CreateIndex
CREATE INDEX "ClientPartner_organizationId_idx" ON "ClientPartner"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientPartner_clientId_cuit_key" ON "ClientPartner"("clientId", "cuit");

-- CreateIndex
CREATE UNIQUE INDEX "ClientPartner_id_clientId_organizationId_key" ON "ClientPartner"("id", "clientId", "organizationId");

-- CreateIndex
CREATE INDEX "ClientOfficer_clientId_idx" ON "ClientOfficer"("clientId");

-- CreateIndex
CREATE INDEX "ClientOfficer_organizationId_idx" ON "ClientOfficer"("organizationId");

-- CreateIndex
CREATE INDEX "ClientMinute_clientId_heldOn_idx" ON "ClientMinute"("clientId", "heldOn");

-- CreateIndex
CREATE INDEX "ClientMinute_organizationId_idx" ON "ClientMinute"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientMinute_id_clientId_organizationId_key" ON "ClientMinute"("id", "clientId", "organizationId");

-- CreateIndex
CREATE INDEX "ClientCapitalEvent_clientId_date_idx" ON "ClientCapitalEvent"("clientId", "date");

-- CreateIndex
CREATE INDEX "ClientCapitalEvent_organizationId_idx" ON "ClientCapitalEvent"("organizationId");

-- CreateIndex
CREATE INDEX "ClientContribution_clientId_integratedOn_idx" ON "ClientContribution"("clientId", "integratedOn");

-- CreateIndex
CREATE INDEX "ClientContribution_partnerId_idx" ON "ClientContribution"("partnerId");

-- CreateIndex
CREATE INDEX "ClientContribution_organizationId_idx" ON "ClientContribution"("organizationId");

-- CreateIndex
CREATE INDEX "ClientPartnerLoan_clientId_date_idx" ON "ClientPartnerLoan"("clientId", "date");

-- CreateIndex
CREATE INDEX "ClientPartnerLoan_partnerId_idx" ON "ClientPartnerLoan"("partnerId");

-- CreateIndex
CREATE INDEX "ClientPartnerLoan_organizationId_idx" ON "ClientPartnerLoan"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "StudioAuditor_organizationId_cuit_key" ON "StudioAuditor"("organizationId", "cuit");

-- AddForeignKey
ALTER TABLE "ClientCorporate" ADD CONSTRAINT "ClientCorporate_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientPartner" ADD CONSTRAINT "ClientPartner_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientOfficer" ADD CONSTRAINT "ClientOfficer_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientMinute" ADD CONSTRAINT "ClientMinute_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientCapitalEvent" ADD CONSTRAINT "ClientCapitalEvent_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientCapitalEvent" ADD CONSTRAINT "ClientCapitalEvent_minuteId_clientId_organizationId_fkey" FOREIGN KEY ("minuteId", "clientId", "organizationId") REFERENCES "ClientMinute"("id", "clientId", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientContribution" ADD CONSTRAINT "ClientContribution_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientContribution" ADD CONSTRAINT "ClientContribution_partnerId_clientId_organizationId_fkey" FOREIGN KEY ("partnerId", "clientId", "organizationId") REFERENCES "ClientPartner"("id", "clientId", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientContribution" ADD CONSTRAINT "ClientContribution_approvalMinuteId_clientId_organizationI_fkey" FOREIGN KEY ("approvalMinuteId", "clientId", "organizationId") REFERENCES "ClientMinute"("id", "clientId", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientPartnerLoan" ADD CONSTRAINT "ClientPartnerLoan_clientId_organizationId_fkey" FOREIGN KEY ("clientId", "organizationId") REFERENCES "Client"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientPartnerLoan" ADD CONSTRAINT "ClientPartnerLoan_partnerId_clientId_organizationId_fkey" FOREIGN KEY ("partnerId", "clientId", "organizationId") REFERENCES "ClientPartner"("id", "clientId", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudioAuditor" ADD CONSTRAINT "StudioAuditor_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Valores admitidos (lib/eecc/catalog.ts, lib/eecc/jurisdictions-v1.ts y lib/eecc/entity.ts).
ALTER TABLE "ChartAccount" ADD CONSTRAINT "ChartAccount_eecc_check" CHECK (
    ("eeccEspGroup" IS NULL OR "eeccEspGroup" IN ('CASH_BANKS','INVESTMENTS','TRADE_RECEIVABLES','OTHER_RECEIVABLES','TAX_CREDITS','INVENTORIES','FIXED_ASSETS','INTANGIBLES','TRADE_PAYABLES','TAX_PAYABLES','PAYROLL_PAYABLES','LOANS','OTHER_PAYABLES','PROVISIONS','EQ_CAPITAL','EQ_CAPITAL_ADJ','EQ_CONTRIBUTIONS','EQ_CONTRIBUTIONS_ADJ','EQ_LEGAL_RESERVE','EQ_OTHER_RESERVES','EQ_RETAINED','RESULT'))
    AND ("eeccTermClass" IS NULL OR "eeccTermClass" IN ('CURRENT','NON_CURRENT','BY_MATURITY'))
    AND ("eeccErGroup" IS NULL OR "eeccErGroup" IN ('SALES','COST','SELLING','ADMIN','FINANCING','FIN_HOLDING','OTHER_INCOME_EXPENSE','INCOME_TAX'))
    AND ("eeccExpenseFunction" IS NULL OR "eeccExpenseFunction" IN ('COST','SELLING','ADMIN','FINANCING'))
    AND ("eeccExpenseNature" IS NULL OR "eeccExpenseNature" IN ('DEPRECIATION','SALARIES','SOCIAL_CHARGES','STAFF_OTHER','FEES','IIBB','OTHER_TAXES','BANK_EXPENSES','FREIGHT','FUEL','MAINTENANCE','ADVERTISING','RENT','UTILITIES','INSURANCE','STATIONERY','SOFTWARE','CLEANING','MATERIALS','SUBCONTRACTS','TRAVEL','PAYMENT_FEES','OPERATING','GENERAL','SUNDRY_ADMIN','INTEREST'))
    AND ("eeccAnnex" IS NULL OR "eeccAnnex" IN ('I','II','III','V','VI'))
    AND ("eeccCashFlow" IS NULL OR "eeccCashFlow" IN ('CASH','CASH_EQUIVALENT','OPERATING','INVESTING','FINANCING'))
);
ALTER TABLE "FiscalYear" ADD CONSTRAINT "FiscalYear_eecc_check" CHECK (
    ("number" IS NULL OR "number" BETWEEN 1 AND 999)
    AND ("entitySize" IS NULL OR "entitySize" IN ('SMALL','MEDIUM','OTHER'))
    AND "status" IN ('OPEN','CLOSING','CLOSED','ISSUED')
);
ALTER TABLE "ClientCorporate" ADD CONSTRAINT "ClientCorporate_values_check" CHECK (
    ("legalForm" IS NULL OR "legalForm" IN ('SAS','SRL','SA','SAU','SECTION_IV','CIVIL_ASSOCIATION','FOUNDATION','OTHER'))
    AND ("jurisdiction" IS NULL OR "jurisdiction" IN ('SANTA_CRUZ','CABA','TIERRA_DEL_FUEGO','SAN_LUIS'))
    AND (("fiscalCloseDay" IS NULL AND "fiscalCloseMonth" IS NULL) OR ("fiscalCloseDay" IS NOT NULL AND "fiscalCloseMonth" IS NOT NULL AND "fiscalCloseMonth" BETWEEN 1 AND 12 AND "fiscalCloseDay" BETWEEN 1 AND (CASE WHEN "fiscalCloseMonth" = 2 THEN 29 WHEN "fiscalCloseMonth" IN (4, 6, 9, 11) THEN 30 ELSE 31 END)))
    AND NOT ("noAmendments" AND ("lastAmendmentOn" IS NOT NULL OR "lastAmendmentReference" IS NOT NULL))
);
ALTER TABLE "ClientPartner" ADD CONSTRAINT "ClientPartner_values_check" CHECK (
    length(btrim("fullName")) >= 1 AND "cuit" ~ '^[0-9]{2}-[0-9]{8}-[0-9]$' AND ("sharePercent" IS NULL OR ("sharePercent" > 0 AND "sharePercent" <= 100))
);
ALTER TABLE "ClientOfficer" ADD CONSTRAINT "ClientOfficer_values_check" CHECK (
    length(btrim("fullName")) >= 1 AND length(btrim("position")) >= 1 AND "cuit" ~ '^[0-9]{2}-[0-9]{8}-[0-9]$'
    AND ("mandateFrom" IS NULL OR "mandateTo" IS NULL OR "mandateFrom" <= "mandateTo")
);
ALTER TABLE "ClientMinute" ADD CONSTRAINT "ClientMinute_values_check" CHECK (
    "kind" IN ('PARTNERS','BOARD','ADMINISTRATION') AND length(btrim("topics")) >= 1
);
ALTER TABLE "ClientCapitalEvent" ADD CONSTRAINT "ClientCapitalEvent_values_check" CHECK (
    "kind" IN ('SUBSCRIPTION','PAYMENT','INCREASE','REDUCTION') AND length(btrim("shareClass")) >= 1
    AND "quantity" >= 0 AND "nominalValue" > 0 AND "subscribedAmount" >= 0 AND "paidInAmount" >= 0
    AND ("kind" NOT IN ('SUBSCRIPTION','INCREASE') OR "paidInAmount" <= "subscribedAmount")
);
ALTER TABLE "ClientContribution" ADD CONSTRAINT "ClientContribution_values_check" CHECK (
    "amount" > 0 AND "medium" IN ('TRANSFER','DEPOSIT','CASH','OTHER')
);
ALTER TABLE "ClientPartnerLoan" ADD CONSTRAINT "ClientPartnerLoan_values_check" CHECK (
    "amount" > 0 AND "direction" IN ('RECEIVED','GRANTED')
);
ALTER TABLE "StudioAuditor" ADD CONSTRAINT "StudioAuditor_values_check" CHECK (
    length(btrim("fullName")) >= 1 AND length(btrim("title")) >= 1 AND length(btrim("registration")) >= 1 AND "cuit" ~ '^[0-9]{2}-[0-9]{8}-[0-9]$'
);

-- Tablas sólo del servidor (Prisma, rol propietario): RLS sin políticas.
ALTER TABLE "ClientCorporate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientPartner" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientOfficer" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientMinute" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientCapitalEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientContribution" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientPartnerLoan" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "StudioAuditor" ENABLE ROW LEVEL SECURITY;

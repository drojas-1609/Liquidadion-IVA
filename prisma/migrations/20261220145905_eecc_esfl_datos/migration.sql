-- EECC E6a: entidades sin fines de lucro (CENCyA 28), datos y plan de cuentas.
-- ChartAccount: tipo de recurso y destino del gasto ordinario (especificación 8.8);
-- la restricción de valores admitidos se amplía con los rubros y el renglón de
-- CENCyA 28 (lib/eecc/catalog.ts). Los valores existentes siguen admitidos.
-- ClientCorporate: exención de ganancias (CENCyA 28, nota 6) y presentación de la
-- evolución del PN (estado combinado, RT 54 párr. 733, o estados separados).
-- No modifica datos existentes: columnas nuevas NULL o false por defecto.

-- AlterTable
ALTER TABLE "ChartAccount" ADD COLUMN     "eeccExpenseDestination" VARCHAR(10),
ADD COLUMN     "eeccResourceType" VARCHAR(10);

-- AlterTable
ALTER TABLE "ClientCorporate" ADD COLUMN     "esflEepnMode" VARCHAR(10),
ADD COLUMN     "incomeTaxExempt" BOOLEAN NOT NULL DEFAULT false;

-- Valores admitidos (lib/eecc/catalog.ts): reemplaza la restricción de la migración 20261211090000_eecc_entity_data.
ALTER TABLE "ChartAccount" DROP CONSTRAINT "ChartAccount_eecc_check";
ALTER TABLE "ChartAccount" ADD CONSTRAINT "ChartAccount_eecc_check" CHECK (
    ("eeccEspGroup" IS NULL OR "eeccEspGroup" IN ('CASH_BANKS','INVESTMENTS','TRADE_RECEIVABLES','OTHER_RECEIVABLES','TAX_CREDITS','INVENTORIES','FIXED_ASSETS','INTANGIBLES','TRADE_PAYABLES','TAX_PAYABLES','PAYROLL_PAYABLES','LOANS','OTHER_PAYABLES','PROVISIONS','RECEIVABLES_IN_KIND','ASSOC_RECEIVABLES','OTHER_RECEIVABLES_IN_KIND','INVESTMENT_PROPERTY','OTHER_INVESTMENTS','OTHER_ASSETS','PAYABLES_IN_KIND','GOVERNMENT_GRANTS','SPECIFIC_FUNDS','EQ_SPECIFIC_FUNDS','EQ_SPECIFIC_RESERVE','EQ_CAPITAL','EQ_CAPITAL_ADJ','EQ_CONTRIBUTIONS','EQ_CONTRIBUTIONS_ADJ','EQ_LEGAL_RESERVE','EQ_OTHER_RESERVES','EQ_RETAINED','RESULT'))
    AND ("eeccTermClass" IS NULL OR "eeccTermClass" IN ('CURRENT','NON_CURRENT','BY_MATURITY'))
    AND ("eeccErGroup" IS NULL OR "eeccErGroup" IN ('SALES','COST','SELLING','ADMIN','FINANCING','FIN_HOLDING','OTHER_INCOME_EXPENSE','INCOME_TAX','ORDINARY'))
    AND ("eeccExpenseFunction" IS NULL OR "eeccExpenseFunction" IN ('COST','SELLING','ADMIN','FINANCING'))
    AND ("eeccExpenseNature" IS NULL OR "eeccExpenseNature" IN ('DEPRECIATION','SALARIES','SOCIAL_CHARGES','STAFF_OTHER','FEES','IIBB','OTHER_TAXES','BANK_EXPENSES','FREIGHT','FUEL','MAINTENANCE','ADVERTISING','RENT','UTILITIES','INSURANCE','STATIONERY','SOFTWARE','CLEANING','MATERIALS','SUBCONTRACTS','TRAVEL','PAYMENT_FEES','OPERATING','GENERAL','SUNDRY_ADMIN','INTEREST'))
    AND ("eeccAnnex" IS NULL OR "eeccAnnex" IN ('I','II','III','V','VI'))
    AND ("eeccCashFlow" IS NULL OR "eeccCashFlow" IN ('CASH','CASH_EQUIVALENT','OPERATING','INVESTING','FINANCING'))
    AND ("eeccResourceType" IS NULL OR "eeccResourceType" IN ('GENERAL','SPECIFIC','SUNDRY','SUBSIDY'))
    AND ("eeccExpenseDestination" IS NULL OR "eeccExpenseDestination" IN ('GENERAL','SPECIFIC','SUNDRY'))
);
-- Exención y modo del EEPN sólo en entidades sin fines de lucro (lib/eecc/entity.ts).
ALTER TABLE "ClientCorporate" ADD CONSTRAINT "ClientCorporate_esfl_check" CHECK (
    ("esflEepnMode" IS NULL OR "esflEepnMode" IN ('COMBINED','SEPARATE'))
    AND ("nonProfit" OR (NOT "incomeTaxExempt" AND "esflEepnMode" IS NULL))
);

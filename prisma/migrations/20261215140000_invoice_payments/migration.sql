CREATE TABLE "InvoicePayment" (
 "id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL, "clientId" TEXT NOT NULL,
 "invoiceId" TEXT NOT NULL, "movementId" TEXT UNIQUE REFERENCES "BankMovement"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
 "entryId" TEXT UNIQUE REFERENCES "JournalEntry"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
 "date" DATE NOT NULL, "amount" DECIMAL(18,2) NOT NULL CHECK ("amount">0),
 "source" VARCHAR(10) NOT NULL, "reference" VARCHAR(80) NOT NULL,
 "createdById" UUID NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("invoiceId","organizationId") REFERENCES "Invoice"("id","organizationId") ON UPDATE CASCADE ON DELETE RESTRICT,
 UNIQUE ("clientId","reference"),
 CHECK (("source"='CASH' AND "entryId" IS NOT NULL AND "movementId" IS NULL) OR
        ("source" IN ('AUTO','BANK') AND "movementId" IS NOT NULL AND "entryId" IS NULL))
);
CREATE INDEX "InvoicePayment_invoiceId_organizationId_idx" ON "InvoicePayment"("invoiceId","organizationId");
ALTER TABLE "InvoicePayment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('CASH_INVOICE', 'VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK', 'CARD_STATEMENT', 'OPENING', 'AXI', 'DEPRECIATION', 'INVENTORY', 'INVESTMENT'));

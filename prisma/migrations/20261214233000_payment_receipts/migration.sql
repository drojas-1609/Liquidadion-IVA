CREATE TABLE "PaymentReceipt" (
    "entryId" TEXT PRIMARY KEY REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "obligationId" TEXT NOT NULL REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "backupId" TEXT NOT NULL REFERENCES "DocumentBackup"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "movementId" TEXT REFERENCES "BankMovement"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "clientId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "reference" VARCHAR(60) NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL CHECK ("amount" > 0),
    "date" DATE NOT NULL,
    "accountId" TEXT NOT NULL,
    CHECK ("entryId" <> "obligationId"),
    FOREIGN KEY ("clientId","organizationId") REFERENCES "Client"("id","organizationId") ON DELETE RESTRICT ON UPDATE CASCADE
);
ALTER TABLE "PaymentReceipt" ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX "PaymentReceipt_backupId_key" ON "PaymentReceipt"("backupId");
CREATE UNIQUE INDEX "PaymentReceipt_movementId_key" ON "PaymentReceipt"("movementId");
CREATE UNIQUE INDEX "PaymentReceipt_clientId_reference_key" ON "PaymentReceipt"("clientId","reference");
CREATE INDEX "PaymentReceipt_organizationId_clientId_obligationId_idx" ON "PaymentReceipt"("organizationId","clientId","obligationId");
CREATE INDEX "PaymentReceipt_obligationId_idx" ON "PaymentReceipt"("obligationId");
CREATE TABLE "CmWorkpaper" (
 "periodId" TEXT NOT NULL,
 "organizationId" TEXT NOT NULL,
 "data" JSONB NOT NULL,
 PRIMARY KEY ("periodId","organizationId"),
 FOREIGN KEY ("periodId","organizationId") REFERENCES "Period"("id","organizationId") ON DELETE CASCADE ON UPDATE CASCADE
);
ALTER TABLE "CmWorkpaper" ENABLE ROW LEVEL SECURITY;

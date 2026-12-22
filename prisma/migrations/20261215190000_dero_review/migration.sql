CREATE TABLE "DeroReview" (
 "id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL, "clientId" TEXT NOT NULL,
 "fingerprint" TEXT NOT NULL UNIQUE, "date" TEXT NOT NULL, "label" TEXT NOT NULL,
 "amount" TEXT NOT NULL, "targetId" TEXT, "approvedBy" UUID, "approvedAt" TIMESTAMP(3),
 "invoiceId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("clientId","organizationId") REFERENCES "Client"("id","organizationId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "DeroReview_organizationId_clientId_invoiceId_idx" ON "DeroReview"("organizationId","clientId","invoiceId");
ALTER TABLE "DeroReview" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "DeroReview" FROM anon, authenticated;

ALTER TABLE "ClientCmPoint" ADD COLUMN "article" INTEGER CHECK ("article" BETWEEN 2 AND 14);
ALTER TABLE "Client" ALTER COLUMN "defaultIibbRate" SET DEFAULT 0;
CREATE TABLE "BillingAccess" (
 "userId" UUID PRIMARY KEY,
 "organizationId" TEXT NOT NULL,
 "clientId" TEXT NOT NULL,
 "active" BOOLEAN NOT NULL DEFAULT false,
 UNIQUE ("userId","clientId","organizationId"),
 FOREIGN KEY ("clientId","organizationId") REFERENCES "Client"("id","organizationId") ON DELETE CASCADE ON UPDATE CASCADE
);
ALTER TABLE "BillingAccess" ENABLE ROW LEVEL SECURITY;
CREATE TABLE "BillingDraft" (
 "id" TEXT PRIMARY KEY,
 "userId" UUID NOT NULL,
 "organizationId" TEXT NOT NULL,
 "clientId" TEXT NOT NULL,
 "recipient" TEXT NOT NULL,
 "concept" TEXT NOT NULL,
 "amount" DECIMAL(18,2) NOT NULL CHECK ("amount">0),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("userId","clientId","organizationId") REFERENCES "BillingAccess"("userId","clientId","organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "BillingDraft_userId_createdAt_idx" ON "BillingDraft"("userId","createdAt");
ALTER TABLE "BillingDraft" ENABLE ROW LEVEL SECURITY;

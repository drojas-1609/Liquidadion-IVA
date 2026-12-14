CREATE TABLE "ClientCmPoint" (
 "id" TEXT PRIMARY KEY,
 "organizationId" TEXT NOT NULL,
 "clientId" TEXT NOT NULL,
 "pointOfSale" INTEGER NOT NULL CHECK ("pointOfSale" BETWEEN 1 AND 99999),
 "jurisdiction" TEXT CHECK ("jurisdiction" ~ '^9(0[1-9]|1[0-9]|2[0-4])$'),
 "since" INTEGER NOT NULL CHECK ("since" % 100 BETWEEN 1 AND 12),
 "until" INTEGER CHECK ("until" >= "since" AND "until" % 100 BETWEEN 1 AND 12),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("clientId","organizationId") REFERENCES "Client"("id","organizationId") ON UPDATE CASCADE ON DELETE CASCADE
);
CREATE INDEX "ClientCmPoint_clientId_organizationId_createdAt_idx" ON "ClientCmPoint"("clientId","organizationId","createdAt");
ALTER TABLE "ClientCmPoint" ENABLE ROW LEVEL SECURITY;

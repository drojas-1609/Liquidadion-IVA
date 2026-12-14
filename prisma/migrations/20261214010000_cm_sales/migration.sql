CREATE TABLE "CmSalesRule" (
  "periodId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "jurisdiction" TEXT CHECK ("jurisdiction" ~ '^9(0[1-9]|1[0-9]|2[0-4])$'),
  "article" INTEGER CHECK ("article" BETWEEN 2 AND 14),
  PRIMARY KEY ("periodId", "organizationId", "target"),
  FOREIGN KEY ("periodId", "organizationId") REFERENCES "Period"("id","organizationId") ON UPDATE CASCADE ON DELETE CASCADE,
  CHECK ("jurisdiction" IS NOT NULL OR "article" IS NOT NULL)
);
ALTER TABLE "CmSalesRule" ENABLE ROW LEVEL SECURITY;

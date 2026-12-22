BEGIN;
ALTER TABLE "InvoicePayment" DROP CONSTRAINT "InvoicePayment_movementId_key", DROP CONSTRAINT "InvoicePayment_check",
 ADD COLUMN "creditId" TEXT REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 ADD CONSTRAINT "InvoicePayment_source_check" CHECK (
 ("source"='CASH' AND "entryId" IS NOT NULL AND "movementId" IS NULL AND "creditId" IS NULL) OR
 ("source" IN ('AUTO','BANK') AND "movementId" IS NOT NULL AND "entryId" IS NULL AND "creditId" IS NULL) OR
 ("source"='CREDIT' AND "creditId" IS NOT NULL AND "creditId"<>"invoiceId" AND "entryId" IS NULL AND "movementId" IS NULL));
CREATE INDEX "InvoicePayment_movementId_idx" ON "InvoicePayment"("movementId");
CREATE INDEX "InvoicePayment_creditId_idx" ON "InvoicePayment"("creditId");
ALTER TABLE "TaxRecord" ADD COLUMN "review" VARCHAR(12) NOT NULL DEFAULT 'LEGACY' CHECK ("review" IN ('LEGACY','REPORTED','PENDING','APPROVED','REJECTED')),
 ADD COLUMN "evidence" VARCHAR(240), ADD COLUMN "reviewer" UUID, ADD COLUMN "reviewedAt" TIMESTAMP(3);
CREATE FUNCTION public.reset_tax_review() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NEW.type IN ('PERCEPCION IIBB','RETENCION IIBB','SIRCREB','SIRTAC','PERCEPCION IVA','RETENCION IVA') AND
 (TG_OP='INSERT' OR (to_jsonb(NEW)-ARRAY['review','reviewer','evidence','reviewedAt','updatedAt','updatedById']) IS DISTINCT FROM
 (to_jsonb(OLD)-ARRAY['review','reviewer','evidence','reviewedAt','updatedAt','updatedById'])) THEN
 NEW.review := CASE WHEN NEW."importSource" IS NOT NULL AND TG_OP='INSERT' THEN 'REPORTED' ELSE 'PENDING' END;
 NEW.evidence:=NULL; NEW.reviewer:=NULL; NEW."reviewedAt":=NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reset_tax_review BEFORE INSERT OR UPDATE ON "TaxRecord" FOR EACH ROW EXECUTE FUNCTION public.reset_tax_review();
COMMIT;

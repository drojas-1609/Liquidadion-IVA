-- AlterTable
ALTER TABLE "ArcaFilingRun" ADD COLUMN     "action" VARCHAR(8) NOT NULL DEFAULT 'LOAD',
ADD COLUMN     "clickReservedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "arcaSubmissionEnabled" BOOLEAN NOT NULL DEFAULT false;

-- Sólo una reserva irreversible por período y acción. Una respuesta incierta
-- conserva la reserva; un reintento del worker nunca obtiene un segundo clic.
ALTER TABLE "ArcaFilingRun" DROP CONSTRAINT "ArcaFilingRun_status_check";
ALTER TABLE "ArcaFilingRun" ADD CONSTRAINT "ArcaFilingRun_status_check"
CHECK ("status" IN ('RUNNING','LOADED','DIFFERENCES','AUTH_REQUIRED','FAILED','VERIFY_IN_ARCA','SUBMITTED'));
ALTER TABLE "ArcaFilingRun" ADD CONSTRAINT "ArcaFilingRun_submission_check"
CHECK (("action" = 'LOAD' AND "clickReservedAt" IS NULL AND "status" NOT IN ('VERIFY_IN_ARCA','SUBMITTED'))
    OR ("action" IN ('BOOK','F2051') AND "status" <> 'LOADED' AND
        (("status" IN ('VERIFY_IN_ARCA','SUBMITTED')) = ("clickReservedAt" IS NOT NULL))));
CREATE UNIQUE INDEX "ArcaFilingRun_one_submission" ON "ArcaFilingRun"("periodId","action")
WHERE "clickReservedAt" IS NOT NULL;

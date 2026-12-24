import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("sólo permite pagos sin comprobante: no borra ni reescribe datos", () => {
    const sql = readFileSync("prisma/migrations/20261224170456_payment_without_receipt/migration.sql", "utf8").replace(/^--.*$/gm, "").trim();
    expect(sql).toBe('ALTER TABLE "PaymentReceipt" ALTER COLUMN "backupId" DROP NOT NULL;');
});

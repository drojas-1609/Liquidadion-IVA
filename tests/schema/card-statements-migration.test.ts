import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261205090000_card_statements";
const sql = readFileSync(join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
const code = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

describe(`migración ${MIGRATION} — revisión estática`, () => {
    it("aditiva: sólo agrega columnas nullable, amplía CHECK y crea un índice; no borra ni actualiza datos", () => {
        expect(code).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|DROP TABLE|DROP COLUMN|ALTER COLUMN|RENAME)\b/i);
        expect(code).not.toMatch(/ADD COLUMN "[^"]+" [A-Z0-9(), ]+ NOT NULL/i);
        // Los únicos DROP son de CHECK que se vuelven a crear ampliados.
        const drops = [...code.matchAll(/DROP CONSTRAINT "([^"]+)"/g)].map((m) => m[1]);
        expect(drops).toEqual(["FinancialAccount_kind_check", "FinancialAccount_format_check", "BankMovement_state_check", "JournalEntry_kind_check"]);
        for (const c of drops) expect(code).toContain(`ADD CONSTRAINT "${c}" CHECK`);
    });
    it("los CHECK ampliados conservan los valores anteriores", () => {
        expect(code).toContain(`CHECK ("kind" IN ('BANK', 'WALLET', 'CARD'))`);
        expect(code).toContain(`'BNA', 'GALICIA', 'SANTANDER', 'MERCADOPAGO', 'CARD_SANTANDER', 'CARD_GALICIA', 'CARD_BNA_MC', 'CARD_BNA_VISA'`);
        expect(code).toContain(`'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK', 'CARD_STATEMENT'`);
        expect(code).toContain(`("amount" <> 0 OR COALESCE("usdAmount", 0) <> 0)`);
    });
});

import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { CARD_FORMATS } from "@/lib/card-statements/parse";
import type { StatementFormat } from "@/lib/bank-statements/parse";

it("la última restricción de cuentas admite todos los formatos de los lectores", () => {
    const formats: Record<StatementFormat, true> = {
        BNA: true, GALICIA: true, SANTANDER: true, MERCADOPAGO: true,
        HIPOTECARIO: true, SANTA_CRUZ: true, PATAGONIA: true,
    };
    const dir = "prisma/migrations";
    const check = /ADD CONSTRAINT "FinancialAccount_format_check" CHECK\s*\("format" IN\s*\(([^)]+)\)\)/;
    const current = readdirSync(dir).filter(name => /^\d{14}_/.test(name)).sort().reverse()
        .map(name => readFileSync(`${dir}/${name}/migration.sql`, "utf8"))
        .find(sql => sql.includes('ADD CONSTRAINT "FinancialAccount_format_check"'));
    const values = current?.match(check)?.[1].match(/'[A-Z_]+'/g)?.map(s => s.slice(1,-1));
    expect(values?.sort()).toEqual([...Object.keys(formats), ...CARD_FORMATS].sort());
});

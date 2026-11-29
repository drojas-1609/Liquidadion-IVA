import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { cuitsIn, matchMovement, nameTokens, rulePatternFrom, type MatchContext } from "@/lib/bank-statements/match";
import { buildStatementEntry, statementSourceKey, type EntryMovement } from "@/lib/bank-statements/entry";
import { chartModelAccounts, isImputableCode } from "@/lib/accounting/chart-models";

// Datos SINTÉTICOS: CUIT con dígito verificador válido pero inventados.
const D = (v: string) => new Prisma.Decimal(v);
const accounts = chartModelAccounts("SERVICES").filter((a) => isImputableCode(a.code)).map((a) => ({ code: a.code, name: a.name, role: a.role ?? null }));
const code = (name: string) => accounts.find((a) => a.name === name)!.code;

const CP_SUPPLIER = { id: "cp1", docNumber: "30711111111", name: "HOTEL SINTETICO SRL", category: "PURCHASES", contraAccountCode: null };
const CP_CUSTOMER = { id: "cp2", docNumber: "20111111112", name: "PEREZ ANA BEATRIZ", category: "SALES", contraAccountCode: null };
const ctx = (over: Partial<MatchContext> = {}): MatchContext => ({
    financialAccountId: "fa1",
    ownAccountRefs: ["0000003100000000000001"],
    clientCuit: "20222222223",
    rules: [],
    counterparties: [CP_SUPPLIER, CP_CUSTOMER],
    accounts,
    ...over,
});
const mv = (description: string, amount: string) => ({ description, amount: D(amount) });

describe("cuitsIn / nameTokens / rulePatternFrom", () => {
    it("sólo acepta CUIT con dígito verificador válido", () => {
        expect(cuitsIn("DEBIN 30711111111 y 30711111119 y 30-71111111-1")).toEqual(["30711111111"]);
    });
    it("normaliza nombres y descarta forma societaria", () => {
        expect(nameTokens("Hotel Sintético S.R.L.")).toEqual(["HOTEL", "SINTETICO"]);
    });
    it("arma el patrón sin referencias largas", () => {
        expect(rulePatternFrom("DEBITO AUTOMATICO 000157313 Nación Seguros")).toBe("DEBITO AUTOMATICO NACION SEGUROS");
    });
});

describe("matchMovement", () => {
    it("transferencia a otra cuenta propia (CVU) → transferencia propia sugerida", () => {
        expect(matchMovement(mv("Transferencia enviada CVU 0000003100000000000001", "-100,00".replace(",", ".")), ctx())).toMatchObject({ target: "OWN_TRANSFER", status: "SUGGESTED", matchSource: "OWN" });
    });

    it("regla aprendida: gana la más específica y queda confirmada", () => {
        const rules = [
            { id: "r1", financialAccountId: null, direction: "OUT" as const, pattern: "DEBITO AUTOMATICO", target: "ACCOUNT" as const, counterpartyId: null, accountCode: code("Gastos varios") },
            { id: "r2", financialAccountId: null, direction: "OUT" as const, pattern: "DEBITO AUTOMATICO NACION SEGUROS", target: "ACCOUNT" as const, counterpartyId: null, accountCode: code("Seguros") },
        ];
        expect(matchMovement(mv("DEBITO AUTOMATICO 000157313 NACION SEGUROS", "-50"), ctx({ rules }))).toMatchObject({ status: "CONFIRMED", accountCode: code("Seguros"), ruleId: "r2" });
    });

    it("CUIT de una ficha en la descripción → ficha con su contrapartida", () => {
        expect(matchMovement(mv("TRANSFERENCIAS CASH PROVEEDORES HOTEL 30711111111", "-500"), ctx())).toMatchObject({ status: "CONFIRMED", target: "COUNTERPARTY", counterpartyId: "cp1", accountCode: code("Proveedores"), matchSource: "CUIT" });
    });

    it("la contrapartida propia de la ficha tiene prioridad", () => {
        const cp = { ...CP_SUPPLIER, contraAccountCode: code("Documentos a pagar") };
        expect(matchMovement(mv("PAGO 30711111111", "-500"), ctx({ counterparties: [cp] })).accountCode).toBe(code("Documentos a pagar"));
    });

    it("gastos e impuestos bancarios por defecto", () => {
        expect(matchMovement(mv("GRAVAMEN LEY 25413 S/CRED", "-3"), ctx())).toMatchObject({ status: "CONFIRMED", accountCode: code("Impuesto a los débitos y créditos (no computable)") });
        expect(matchMovement(mv("PERCEP. IVA IVA RG 4240", "-9"), ctx())).toMatchObject({ accountCode: code("IVA percepciones sufridas") });
        expect(matchMovement(mv("Rendimientos", "13"), ctx())).toMatchObject({ accountCode: code("Rendimientos de billeteras virtuales y FCI") });
        expect(matchMovement(mv("PM/TOT. RES. VISA 1207", "-1000"), ctx())).toMatchObject({ accountCode: code("Tarjeta de crédito a pagar") });
    });

    it("nombre de una ficha (sin CUIT) → sugerencia, nunca confirmado", () => {
        expect(matchMovement(mv("Transferencia recibida Ana Beatriz Perez", "1000"), ctx())).toMatchObject({ status: "SUGGESTED", target: "COUNTERPARTY", counterpartyId: "cp2", accountCode: code("Deudores por ventas"), matchSource: "NAME" });
    });

    it("sin coincidencia: cobros a Deudores por ventas (confirmado) y pagos a Proveedores (para revisar)", () => {
        expect(matchMovement(mv("Transferencia recibida Juan Desconocido", "800"), ctx())).toMatchObject({ status: "CONFIRMED", target: "ACCOUNT", accountCode: code("Deudores por ventas"), matchSource: "DEFAULT" });
        expect(matchMovement(mv("Liquidación de dinero", "800"), ctx())).toMatchObject({ accountCode: code("Deudores por ventas") });
        expect(matchMovement(mv("Transferencia enviada Pedro Desconocido", "-800"), ctx())).toMatchObject({ status: "SUGGESTED", accountCode: code("Proveedores") });
    });

    it("lo que no reconoce queda pendiente", () => {
        expect(matchMovement(mv("DEBITO AUTOMATICO 000157313", "-50"), ctx())).toMatchObject({ status: "PENDING", target: null });
    });
});

describe("buildStatementEntry", () => {
    const acc = { financialAccountId: "bank", transitAccountId: "transit", suspenseAccountId: "suspense", idcbExpenseAccountId: "idcb", idcbComputableAccountId: "idcbc" };
    const m = (amount: string, over: Partial<EntryMovement> = {}): EntryMovement => ({ amount: D(amount), status: "CONFIRMED", target: "ACCOUNT", accountId: "x", counterpartyId: null, ...over });
    const run = (movements: EntryMovement[], idcbPercent = 33) =>
        buildStatementEntry({ year: 2026, month: 10, label: "Banco sintético", movements, accounts: acc, idcbPercent, describe: (a, c) => `${a}${c ? `/${c}` : ""}` })!;

    it("neto al banco y contrapartidas agrupadas por cuenta y ficha; cuadra", () => {
        const e = run([
            m("1000", { accountId: "customers" }),
            m("500", { accountId: "customers" }),
            m("-300", { target: "COUNTERPARTY", accountId: "suppliers", counterpartyId: "cp1" }),
            m("-200", { target: "COUNTERPARTY", accountId: "suppliers", counterpartyId: "cp9" }),
        ]);
        expect(e.kind).toBe("BANK_STATEMENT");
        expect(e.date).toBe("2026-10-31");
        const rows = e.lines.map((l) => [l.accountId, l.counterpartyId ?? null, l.debit.toFixed(2), l.credit.toFixed(2)]);
        expect(rows).toEqual([
            ["bank", null, "1000.00", "0.00"],
            ["customers", null, "0.00", "1500.00"],
            ["suppliers", "cp1", "300.00", "0.00"],
            ["suppliers", "cp9", "200.00", "0.00"],
        ]);
    });

    it("pendientes a la cuenta transitoria y transferencias propias a fondos en tránsito", () => {
        const e = run([m("-100", { status: "PENDING", target: null, accountId: null }), m("-400", { target: "OWN_TRANSFER", accountId: null })]);
        expect(e.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([
            ["bank", "0.00", "500.00"],
            ["transit", "400.00", "0.00"],
            ["suspense", "100.00", "0.00"],
        ]);
    });

    it("separa el impuesto a los débitos y créditos en computable y no computable", () => {
        const e = run([m("-100", { accountId: "idcb" })], 33);
        expect(e.lines.map((l) => [l.accountId, l.debit.toFixed(2)])).toEqual([["bank", "0.00"], ["idcbc", "33.00"], ["idcb", "67.00"]]);
    });

    it("sin movimientos no hay asiento; la clave de origen es por cuenta y mes", () => {
        expect(buildStatementEntry({ year: 2026, month: 10, label: "x", movements: [], accounts: acc, idcbPercent: 33, describe: () => "" })).toBeNull();
        expect(statementSourceKey("fa1", 2026, 3)).toBe("BANK:fa1:2026-03");
    });
});

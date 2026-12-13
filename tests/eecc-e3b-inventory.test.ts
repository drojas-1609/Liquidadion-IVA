import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import { computeInventory, inventoryCanonical, parseInventorySheet, parseQuantity, parseSheetDate, serializeInventory, suggestCmvAccount, type InvAccount, type InvInput, type InvItem } from "@/lib/eecc/inventory";
import { computeAxi, type AxiAccount, type AxiInput, type AxiLine } from "@/lib/eecc/axi";

/**
 * Etapa E3b — bienes de cambio: recuento al cierre valuado al costo de la última
 * compra, asiento de existencia final contra el CMV (por diferencia) y efecto en
 * el ajuste por inflación (RT 54 ¶187: valores corrientes al cierre). Datos sintéticos.
 */
const acc = (id: string, code: string, name: string, espGroup: InvAccount["espGroup"], extra: Partial<InvAccount> = {}): InvAccount =>
    ({ id, code, name, imputable: true, espGroup, monetary: null, erGroup: null, ...extra });
const ACCOUNTS: InvAccount[] = [
    acc("merc", "1.1.05", "Mercaderías", "INVENTORIES", { monetary: false }),
    acc("mp", "1.1.06", "Materias primas", "INVENTORIES", { monetary: false }),
    acc("ventas", "4.1.01", "Ventas", "RESULT", { erGroup: "SALES" }),
    acc("cmv", "5.1.01", "Costo de mercaderías vendidas", "RESULT", { erGroup: "COST" }),
    acc("gastos", "5.2.01", "Gastos de administración", "RESULT", { erGroup: "ADMIN" }),
];
const item = (position: number, accountId: string, quantity: string, unitCost: string, extra: Partial<InvItem> = {}): InvItem =>
    ({ accountId, position, code: null, description: `Artículo ${position}`, unit: "u", quantity: D(quantity), unitCost: D(unitCost), lastPurchaseDate: "2026-03-10", ...extra });
const base = (over: Partial<InvInput> = {}): InvInput => ({
    fiscalYear: { startDate: "2026-01-01", endDate: "2026-03-31" },
    items: [item(2, "merc", "10", "25.5"), item(3, "merc", "3", "0.3333")],
    accounts: ACCOUNTS,
    ledgerBalances: new Map([["merc", D(700)], ["cmv", D(150)]]),
    cmvAccountId: "cmv",
    ...over,
});
const entry = (r: ReturnType<typeof computeInventory>) => r.entryLines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]);
const codes = (r: ReturnType<typeof computeInventory>) => r.issues.map((i) => i.code);

describe("EECC E3b · existencia final y costo de ventas", () => {
    it("valúa cantidad × último costo (centavo por artículo) y lleva la cuenta al recuento contra el CMV", () => {
        const r = computeInventory(base());
        expect(r.blocked).toBe(false);
        expect(r.issues).toEqual([]);
        // 10 × 25,50 = 255,00; 3 × 0,3333 = 0,9999 → 1,00.
        expect(r.rows).toHaveLength(1);
        expect([r.rows[0].finalValue.toFixed(2), r.rows[0].ledger.toFixed(2), r.rows[0].adjustment.toFixed(2)]).toEqual(["256.00", "700.00", "-444.00"]);
        // Existencia inicial + compras = 700 → la final es 256: el costo sube 444.
        expect(entry(r)).toEqual([["cmv", "444.00", "0.00"], ["merc", "0.00", "444.00"]]);
        expect([r.cmv.before!.toFixed(2), r.cmv.after!.toFixed(2)]).toEqual(["150.00", "594.00"]);
        const debit = r.entryLines.reduce((s, l) => s.add(l.debit), D(0)), credit = r.entryLines.reduce((s, l) => s.add(l.credit), D(0));
        expect(debit.equals(credit)).toBe(true);
    });

    it("con existencia final mayor al mayor, debita la cuenta y acredita el costo; varias cuentas en un solo asiento", () => {
        const r = computeInventory(base({ items: [item(2, "merc", "100", "10"), item(3, "mp", "5", "4")], ledgerBalances: new Map([["merc", D(900)]]) }));
        expect(r.rows.map((x) => [x.accountId, x.adjustment.toFixed(2)])).toEqual([["merc", "100.00"], ["mp", "20.00"]]);
        expect(entry(r)).toEqual([["merc", "100.00", "0.00"], ["mp", "20.00", "0.00"], ["cmv", "0.00", "120.00"]]);
        expect(r.total.finalValue.toFixed(2)).toBe("1020.00");
    });

    it("sin diferencia no propone asiento", () => {
        const r = computeInventory(base({ ledgerBalances: new Map([["merc", D(256)]]) }));
        expect(r.entryLines).toEqual([]);
        expect(r.blocked).toBe(false);
    });

    it("bloquea sin recuento, sin cuenta del costo, con cuenta del costo inválida, con inventario monetario o cuenta desconocida", () => {
        expect(codes(computeInventory(base({ items: [] })))).toContain("NO_ITEMS");
        expect(computeInventory(base({ cmvAccountId: null })).issues).toContainEqual(expect.objectContaining({ level: "BLOCK", code: "CMV_ACCOUNT" }));
        expect(computeInventory(base({ cmvAccountId: "merc" })).blocked).toBe(true);
        expect(computeInventory(base({ cmvAccountId: "nada" })).blocked).toBe(true);
        const monetary = ACCOUNTS.map((a) => (a.id === "merc" ? { ...a, monetary: true } : a));
        expect(computeInventory(base({ accounts: monetary })).issues).toContainEqual(expect.objectContaining({ level: "BLOCK", code: "ACCOUNT_MONETARY", accountId: "merc" }));
        expect(codes(computeInventory(base({ items: [item(2, "otra", "1", "1")] })))).toContain("ACCOUNT_UNKNOWN");
        const notImp = ACCOUNTS.map((a) => (a.id === "merc" ? { ...a, imputable: false } : a));
        expect(codes(computeInventory(base({ accounts: notImp })))).toContain("ACCOUNT_NOT_IMPUTABLE");
    });

    it("avisa (sin bloquear) atributos, compras fuera del ejercicio, costo cero y cuentas sin recuento", () => {
        const accounts = ACCOUNTS.map((a) => (a.id === "cmv" ? { ...a, erGroup: "ADMIN" as const } : a.id === "merc" ? { ...a, monetary: null } : a));
        const r = computeInventory(base({
            accounts,
            items: [item(2, "merc", "1", "10", { lastPurchaseDate: "2026-04-02" }), item(3, "merc", "1", "10", { lastPurchaseDate: "2025-11-30" }), item(4, "merc", "2", "0")],
            ledgerBalances: new Map([["merc", D(10)], ["mp", D(55)]]),
        }));
        expect(r.blocked).toBe(false);
        expect(codes(r).sort()).toEqual(["ACCOUNT_ATTRIBUTES", "CMV_ATTRIBUTES", "PURCHASE_AFTER_CLOSE", "PURCHASE_BEFORE_YEAR", "UNCOUNTED_ACCOUNT", "ZERO_COST"]);
        expect(r.issues.find((i) => i.code === "PURCHASE_AFTER_CLOSE")!.message).toContain("filas 2");
        // La cuenta sin recuento no se toca.
        expect(r.entryLines.map((l) => l.accountId)).not.toContain("mp");
    });

    it("sugiere la cuenta del costo por renglón o por nombre", () => {
        expect(suggestCmvAccount(ACCOUNTS)).toBe("cmv");
        const two = [...ACCOUNTS, acc("cmv2", "5.1.02", "Costo de servicios", "RESULT", { erGroup: "COST" })];
        expect(suggestCmvAccount(two)).toBe("cmv");
        const none = ACCOUNTS.map((a) => (a.id === "cmv" ? { ...a, erGroup: null } : a));
        expect(suggestCmvAccount(none)).toBe("cmv");
        expect(suggestCmvAccount(ACCOUNTS.filter((a) => a.id !== "cmv"))).toBeNull();
    });

    it("la huella cambia con el recuento, el mayor o la cuenta del costo; el papel es serializable", () => {
        const fp = (i: InvInput) => inventoryCanonical(i, computeInventory(i));
        const a = fp(base());
        expect(fp(base())).toBe(a);
        expect(fp(base({ items: [item(2, "merc", "10", "25.5001"), item(3, "merc", "3", "0.3333")] }))).not.toBe(a);
        expect(fp(base({ ledgerBalances: new Map([["merc", D(701)], ["cmv", D(150)]]) }))).not.toBe(a);
        expect(fp(base({ ledgerBalances: new Map([["merc", D(700)], ["cmv", D(151)]]) }))).not.toBe(a);
        expect(fp(base({ cmvAccountId: "gastos" }))).not.toBe(a);
        const p = serializeInventory(computeInventory(base()));
        expect(JSON.parse(JSON.stringify(p))).toEqual(p);
        expect(p.entryLines[0]).toEqual({ accountId: "cmv", debit: "444.00", credit: "0.00", memo: expect.any(String) });
    });
});

describe("EECC E3b · planilla de inventario", () => {
    const PLAN = [{ id: "merc", code: "1.1.05", legacyCode: "110500" }, { id: "mp", code: "1.1.06", legacyCode: null }];

    it("encuentra el encabezado, lee números es-AR, fechas y la columna de cuenta (también el código anterior)", () => {
        const p = parseInventorySheet([
            ["Inventario al 31/03/2026"],
            [],
            ["Código", "Artículo", "Unidad", "Cantidad", "Costo unitario", "Fecha última compra", "Cuenta", "Total"],
            ["A-1", "Tornillos  6mm", "caja", "1.250,5", "$ 12,3456", "15/03/2026", "1.1.05", "15.438,17"],
            ["A-2", "Tuercas", "u", 40, 2.5, 46091, "110500", 100],
            ["B-1", "Chapa", "kg", "10", "7", "", "1.1.06", ""],
            ["", "Total general", "", "", "", "", "", "15.608,17"],
        ], PLAN, null);
        expect(p.issues).toEqual([]);
        expect(p.items.map((i) => [i.position, i.accountId, i.code, i.description, i.unit, i.quantity.toString(), i.unitCost.toString(), i.lastPurchaseDate])).toEqual([
            [4, "merc", "A-1", "Tornillos 6mm", "caja", "1250.5", "12.3456", "2026-03-15"],
            [5, "merc", "A-2", "Tuercas", "u", "40", "2.5", "2026-03-10"],
            [6, "mp", "B-1", "Chapa", "kg", "10", "7", null],
        ]);
    });

    it("sin columna de cuenta usa la elegida; sin ninguna, lo pide", () => {
        const rows = [["Descripción", "Cantidad", "Costo"], ["Pintura", "2", "1000"]];
        expect(parseInventorySheet(rows, PLAN, "mp").items[0]).toMatchObject({ accountId: "mp", position: 2 });
        expect(parseInventorySheet(rows, PLAN, null).issues).toEqual([expect.objectContaining({ level: "ERROR", message: expect.stringContaining("Cuenta") })]);
    });

    it("informa filas inválidas, totales que no cierran y la falta de encabezado", () => {
        const p = parseInventorySheet([
            ["Descripción", "Cantidad", "Costo unitario", "Total", "Fecha"],
            ["Uno", "-1", "10", "", ""],
            ["Dos", "1", "abc", "", ""],
            ["", "1", "10", "", ""],
            ["Tres", "1", "10", "", "31/02/2026"],
            ["Cuatro", "2", "10", "25", ""],
        ], PLAN, "merc");
        expect(p.issues.filter((i) => i.level === "ERROR").map((i) => i.row)).toEqual([2, 3, 4, 5]);
        expect(p.issues.find((i) => i.level === "WARN")).toMatchObject({ row: 6, message: expect.stringContaining("20.00") });
        expect(p.items).toHaveLength(1);
        expect(parseInventorySheet([["Nombre", "Saldo"]], PLAN, "merc").issues[0].message).toContain("encabezado");
        expect(parseInventorySheet([["Descripción", "Cantidad", "Costo"]], PLAN, "merc").issues[0].message).toContain("no tiene artículos");
        expect(parseInventorySheet([["Descripción", "Cantidad", "Costo", "Cuenta"], ["X", "1", "1", "9.9.99"]], PLAN, null).issues[0].message).toContain("9.9.99");
    });

    it("parsea cantidades y fechas en los formatos habituales", () => {
        expect(parseQuantity("1.234.567,8912")).toEqual(D("1234567.8912"));
        expect(parseQuantity("1,234.5")).toEqual(D("1234.5"));
        expect(parseQuantity("0,33335")).toEqual(D("0.3334"));
        expect(parseQuantity("")).toBe("EMPTY");
        expect(parseQuantity("12a")).toBeNull();
        expect(parseQuantity(Number.NaN)).toBeNull();
        expect(parseSheetDate("1/3/2026")).toBe("2026-03-01");
        expect(parseSheetDate("2026-03-31")).toBe("2026-03-31");
        expect(parseSheetDate(46112)).toBe("2026-03-31");
        expect(parseSheetDate("31/02/2026")).toBeNull();
        expect(parseSheetDate(1.5)).toBeNull();
        expect(parseSheetDate(" ")).toBe("EMPTY");
    });
});

describe("EECC E3b · ajuste por inflación con existencias a valor corriente (RT 54 ¶187)", () => {
    // Índices 12/2025 = 100, 01 = 110, 02 = 120, 03 = 125. Existencia inicial 400 (ajustada),
    // compra de 300 en febrero y recuento al cierre de 500 (asiento de inventario: −200 contra el CMV).
    const a = (id: string, code: string, espGroup: AxiAccount["espGroup"], extra: Partial<AxiAccount> = {}): AxiAccount =>
        ({ id, code, name: id, imputable: true, espGroup, monetary: null, erGroup: null, expenseNature: null, ...extra });
    const accounts: AxiAccount[] = [
        a("caja", "1.1.01", "CASH_BANKS", { monetary: true }),
        a("merc", "1.1.05", "INVENTORIES", { monetary: false }),
        a("capital", "3.1.01", "EQ_CAPITAL"), a("ajcap", "3.1.02", "EQ_CAPITAL_ADJ"), a("rna", "3.3.01", "EQ_RETAINED"),
        a("recpam", "4.9.01", "RESULT", { erGroup: "FIN_HOLDING" }),
        a("cmv", "5.1.01", "RESULT", { erGroup: "COST" }),
    ];
    const ln = (entryId: string, date: string, accountId: string, amount: number): AxiLine => ({ entryId, date, accountId, amount: D(amount) });
    const input = (over: Partial<AxiInput> = {}): AxiInput => ({
        fiscalYear: { startDate: "2026-01-01", endDate: "2026-03-31" },
        accounts,
        adjustedOpening: [{ accountId: "caja", amount: D(600) }, { accountId: "merc", amount: D(400) }, { accountId: "capital", amount: D(-1000) }],
        historicOpening: [{ accountId: "caja", amount: D(600) }, { accountId: "merc", amount: D(400) }, { accountId: "capital", amount: D(-1000) }],
        openingStatus: "PRESENT",
        lines: [ln("c1", "2026-02-10", "merc", 300), ln("c1", "2026-02-10", "caja", -300), ln("inv", "2026-03-31", "merc", -200), ln("inv", "2026-03-31", "cmv", 200)],
        indices: new Map([["2025-12", D(100)], ["2026-01", D(110)], ["2026-02", D(120)], ["2026-03", D(125)]]),
        recpamAccountId: "recpam", tolerance: D(1),
        ...over,
    });
    const row = (r: ReturnType<typeof computeAxi>, id: string) => r.rows.find((x) => x.accountId === id)!;

    it("sin el recuento registrado, reexpresa la cuenta y avisa del consumo por mes de imputación", () => {
        const r = computeAxi(input());
        // 400 × 1,25 + 300 × 125/120 − 200 = 612,50.
        expect(row(r, "merc").restated.toFixed(2)).toBe("612.50");
        expect(row(r, "cmv").restated.toFixed(2)).toBe("200.00");
        expect(r.issues.map((i) => i.code)).toContain("CONSUMPTION");
    });

    it("con el recuento registrado, deja la existencia al valor del cierre y pasa la diferencia al CMV; el RECPAM no cambia", () => {
        const plain = computeAxi(input());
        const r = computeAxi(input({ currentValueAccounts: [{ accountId: "merc", counterpartAccountId: "cmv" }] }));
        expect(row(r, "merc")).toMatchObject({ treatment: "CURRENT_VALUE" });
        expect([row(r, "merc").restated.toFixed(2), row(r, "merc").adjustment.toFixed(2)]).toEqual(["500.00", "0.00"]);
        // CMV en moneda de cierre = 400 × 1,25 + 300 × 125/120 − 500 = 312,50.
        expect([row(r, "cmv").restated.toFixed(2), row(r, "cmv").adjustment.toFixed(2)]).toEqual(["312.50", "112.50"]);
        expect(r.issues.map((i) => i.code)).not.toContain("CONSUMPTION");
        expect(r.recpam.residual.toFixed(2)).toBe(plain.recpam.residual.toFixed(2));
        expect(r.entryLines.find((l) => l.accountId === "merc")).toBeUndefined();
        expect(r.entryLines.find((l) => l.accountId === "cmv")!.debit.toFixed(2)).toBe("112.50");
        const debit = r.entryLines.reduce((s, l) => s.add(l.debit), D(0)), credit = r.entryLines.reduce((s, l) => s.add(l.credit), D(0));
        expect(debit.equals(credit)).toBe(true);
    });

    it("con apertura ajustada distinta de la histórica, la existencia ajustada es igual al recuento y el costo absorbe la diferencia", () => {
        // Apertura ajustada de mercaderías 450 (AXI anterior) contra 400 histórica; el capital se ajusta en 50.
        const adjustedOpening = [{ accountId: "caja", amount: D(600) }, { accountId: "merc", amount: D(450) }, { accountId: "capital", amount: D(-1000) }, { accountId: "ajcap", amount: D(-50) }];
        const r = computeAxi(input({ adjustedOpening, currentValueAccounts: [{ accountId: "merc", counterpartAccountId: "cmv" }] }));
        // Libro ajustado: 450 + 300 − 200 = 550 → se lleva a 500 (−50).
        expect([row(r, "merc").nominal.toFixed(2), row(r, "merc").restated.toFixed(2), row(r, "merc").adjustment.toFixed(2)]).toEqual(["550.00", "500.00", "-50.00"]);
        // CMV = 450 × 1,25 + 300 × 125/120 − 500 = 375,00.
        expect(row(r, "cmv").restated.toFixed(2)).toBe("375.00");
        const plain = computeAxi(input({ adjustedOpening }));
        expect(r.recpam.residual.toFixed(2)).toBe(plain.recpam.residual.toFixed(2));
    });

    it("crea la fila del costo si no tenía movimientos", () => {
        const r = computeAxi(input({ lines: input().lines.filter((l) => l.entryId !== "inv").concat([ln("inv", "2026-03-31", "merc", -200), ln("inv", "2026-03-31", "rna", 200)]), currentValueAccounts: [{ accountId: "merc", counterpartAccountId: "cmv" }] }));
        expect(row(r, "cmv").restated.toFixed(2)).toBe("112.50");
        expect(row(r, "cmv").nominal.toFixed(2)).toBe("0.00");
    });
});

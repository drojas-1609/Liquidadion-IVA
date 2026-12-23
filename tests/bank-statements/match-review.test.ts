import {describe, it, expect, vi} from "vitest";
import type {PrismaClient} from "@prisma/client";
import {D} from "@/lib/decimal";
import {reviewMatches, safePairs, uniquePairs, type ReviewInvoice, type ReviewMovement} from "@/lib/bank-statements/match-review";
import {applyPayment, buildPreview, ledger} from "@/lib/bank-statements/collections";

// TES-02 · datos sintéticos. Un único cálculo para prever, confirmar y conciliar automáticamente.
const CUIT = "20123456786";
const inv = (id: string, due: string, date = "2026-10-05", doc = "80|" + CUIT): ReviewInvoice => ({id, doc, due: D(due), date, key: doc + "|" + D(due).toFixed(2)});
const mov = (id: string, amount: string, o: Partial<ReviewMovement> = {}): ReviewMovement => ({id, doc: "80|" + CUIT, amount: D(amount), date: "2026-10-10", key: "80|" + CUIT + "|" + D(amount).toFixed(2), strong: true, ...o});

describe("TES-02 · clasificación del cruce", () => {
    it("coincidencia única con identificación fuerte; fecha igual también vale", () => {
        expect(reviewMatches([inv("a", "100")], [mov("m", "100")])).toEqual([{movementId: "m", state: "UNIQUE", reason: "UNIQUE", invoiceId: "a", candidateIds: ["a"]}]);
        expect(reviewMatches([inv("a", "100", "2026-10-10")], [mov("m", "100")])[0].state).toBe("UNIQUE");
    });

    it("dos depósitos para una factura o dos facturas para un depósito: ambiguo, sin importar el orden", () => {
        const twoMoves = reviewMatches([inv("a", "100")], [mov("m1", "100"), mov("m2", "100")]);
        expect(twoMoves.map(r => r.state)).toEqual(["AMBIGUOUS", "AMBIGUOUS"]);
        expect(twoMoves[0].reason).toBe("SEVERAL_MOVEMENTS");
        expect(reviewMatches([inv("a", "100")], [mov("m2", "100"), mov("m1", "100")])).toEqual(twoMoves);
        const twoInv = reviewMatches([inv("a", "100"), inv("b", "100")], [mov("m", "100")]);
        expect(twoInv[0]).toMatchObject({state: "AMBIGUOUS", reason: "SEVERAL_INVOICES", invoiceId: null, candidateIds: ["a", "b"]});
        expect(reviewMatches([inv("b", "100"), inv("a", "100")], [mov("m", "100")])).toEqual(twoInv);
        expect(safePairs(twoInv)).toEqual([]);
    });

    it("movimiento con aplicaciones previas: el remanente va a distribución manual, nunca al automático", () => {
        // Movimiento de $100.000 con $40.000 aplicados: quedan $60.000 y no se cruza solo aunque haya una factura de $60.000.
        const rows = reviewMatches([inv("a", "60000")], [mov("m", "60000", {key: "80|" + CUIT + "|100000.00", applied: D("40000"), strong: false})]);
        expect(rows[0]).toMatchObject({state: "PARTIAL", reason: "MOVEMENT_PARTLY_USED"});
        expect(safePairs(rows)).toEqual([]);
    });

    it("factura parcialmente cobrada con saldo exacto es elegible", () => {
        expect(reviewMatches([inv("a", "60000.00")], [mov("m", "60000.00")])[0]).toMatchObject({state: "UNIQUE", invoiceId: "a"});
    });

    it("explica fecha incompatible, identificación débil, pago parcial y falta de factura", () => {
        expect(reviewMatches([inv("a", "100", "2026-10-11")], [mov("m", "100")])[0]).toMatchObject({state: "NO_MATCH", reason: "DATE_BEFORE_INVOICE", invoiceId: "a"});
        expect(reviewMatches([inv("a", "100")], [mov("m", "100", {strong: false})])[0]).toMatchObject({state: "NO_MATCH", reason: "WEAK_IDENTITY"});
        expect(reviewMatches([inv("a", "100")], [mov("m", "40")])[0]).toMatchObject({state: "PARTIAL", reason: "AMOUNT_BELOW_DUE", candidateIds: ["a"]});
        expect(reviewMatches([inv("a", "100", "2026-10-05", "80|20999999995")], [mov("m", "100")])[0]).toMatchObject({state: "NO_MATCH", reason: "NO_INVOICE", candidateIds: []});
    });

    it("las facturas canceladas no cuentan para la unicidad y el cálculo coincide con uniquePairs", () => {
        const invoices = [inv("a", "100"), inv("b", "0")];
        const moves = [mov("m", "100"), mov("n", "250")];
        expect(safePairs(reviewMatches(invoices, moves))).toEqual(uniquePairs(invoices.filter(i => i.due.gt(0)), moves));
    });
});

// ——— Ledger y confirmación con base simulada ———
function fixture(sales = true) {
    const doc = {counterpartyDocNumber: CUIT, counterpartyDocType: 80, counterpartyName: "SINTETICO", pointOfSale: 9, numberTo: null, voucherCode: 1};
    const invoices = [
        {...doc, id: "i1", number: 1, voucherDate: new Date("2026-10-05"), totalAmount: D(120000)},
        {...doc, id: "i2", number: 2, voucherDate: new Date("2026-10-05"), totalAmount: D(120000)},
        {...doc, id: "i3", number: 3, voucherDate: new Date("2026-10-05"), totalAmount: D(90000), counterpartyDocNumber: "20111111112"},
        {...doc, id: "i4", number: 4, voucherDate: new Date("2026-10-05"), totalAmount: D(30000), counterpartyDocNumber: "20222222223"},
    ];
    const m = (id: string, amount: number, cuit: string) => ({id, statementId: "s", financialAccountId: "f", amount: D(sales ? amount : -amount), description: "TRANSFERENCIA " + id, date: new Date("2026-10-10"),
        matchSource: "MANUAL", counterparty: {docType: 80, docNumber: cuit, category: sales ? "SALES" : "PURCHASES", name: "SINTETICO"}, financialAccount: {label: "Banco"}, invoicePayment: []});
    const moves = [m("m120", 120000, CUIT), m("m90", 90000, "20111111112"), m("m30", 30000, "20222222223")];
    const created = vi.fn(async ({data}: {data: unknown[]}) => ({count: data.length}));
    const audit = vi.fn();
    const findMany = {invoice: vi.fn(async () => invoices), bankMovement: vi.fn(async () => moves)};
    const tx = {invoice: {findMany: findMany.invoice}, bankMovement: {findMany: findMany.bankMovement},
        invoicePayment: {findMany: async () => [], createMany: created, findUnique: async () => null}, period: {findFirst: async () => null}, auditLog: {create: audit}};
    const db = {$transaction: (f: (t: typeof tx) => unknown) => f(tx)} as unknown as PrismaClient;
    return {db, tx, created, audit, findMany};
}
const scope = {organizationId: "org", clientId: "cli", profileId: "11111111-1111-4111-8111-111111111111"};

describe("TES-02 · vista previa y confirmación", () => {
    it("ledger acota organización, cliente, libro, signo, moneda, cuenta propia y NC", async () => {
        for (const sales of [true, false]) {
            const {tx, findMany} = fixture(sales);
            await ledger(tx as never, scope, sales);
            const invWhere = (findMany.invoice.mock.calls[0] as unknown as [{where: Record<string, unknown>}])[0].where;
            expect(invWhere).toMatchObject({organizationId: "org", period: {clientId: "cli", organizationId: "org"}, category: sales ? "SALES" : "PURCHASES", currencyCode: "PES"});
            // Con miles de facturas, los pagos anidados hacen fallar la consulta: van aparte.
            const {select} = (findMany.invoice.mock.calls[0] as unknown as [{select: Record<string, unknown>}])[0];
            expect(Object.values(select).every(v => v === true)).toBe(true);
            const movWhere = (findMany.bankMovement.mock.calls[0] as unknown as [{where: Record<string, unknown>}])[0].where;
            expect(movWhere).toMatchObject({organizationId: "org", clientId: "cli", receipt: null, status: "CONFIRMED", target: "COUNTERPARTY", amount: sales ? {gt: 0} : {lt: 0},
                financialAccount: {kind: {in: ["BANK", "WALLET"]}, OR: [{currency: "ARS"}, {currency: null}]}});
        }
    });

    it("aceptación: $120.000 ambiguo sin contar $240.000; resumen sin duplicar movimientos", async () => {
        const {tx} = fixture();
        const p = buildPreview(await ledger(tx as never, scope, true), true, "");
        expect(p.scope).toBe("book");
        expect(p.rows.find(r => r.movementId === "m120")).toMatchObject({state: "AMBIGUOUS", proposal: null, candidates: 2});
        expect(p.summary).toEqual({UNIQUE: {count: 2, amount: "120000.00"}, AMBIGUOUS: {count: 1, amount: "120000.00"}, PARTIAL: {count: 0, amount: "0.00"}, NO_MATCH: {count: 0, amount: "0.00"}});
        // El filtro limita lo visible y avisa lo que queda fuera.
        const f = buildPreview(await ledger(tx as never, scope, true), true, "9-3");
        expect(f).toMatchObject({scope: "filter", hiddenByFilter: 2});
        expect(f.rows.map(r => r.movementId)).toEqual(["m90"]);
    });

    it.each([true, false])("dos pares seguros y se elige uno: una sola aplicación, sin tocar asientos ni fiscal (ventas %s)", async sales => {
        const {db, tx, created, audit} = fixture(sales);
        const p = buildPreview(await ledger(tx as never, scope, sales), sales, "");
        const r = p.rows.find(x => x.movementId === "m90")!;
        const res = await applyPayment(db, scope, {mode: "confirmMatches", sales, pairs: [{movementId: r.movementId, invoiceId: r.proposal!.id, amount: r.proposal!.apply, due: r.proposal!.due}]});
        expect(res).toEqual({count: 1, already: 0, total: "90000.00"});
        expect(created.mock.calls[0][0].data).toEqual([expect.objectContaining({invoiceId: "i3", movementId: "m90", source: "AUTO", reference: "BANK:m90"})]);
        expect(audit.mock.calls[0][0].data.metadata).toEqual({count: 1, kind: sales ? "confirmMatches:sales" : "confirmMatches:purchases", scope: "book", total: "90000.00"});
    });

    it("rechaza el ambiguo, el par alterado y el cruce masivo sin selección", async () => {
        const {db} = fixture();
        await expect(applyPayment(db, scope, {mode: "confirmMatches", sales: true, pairs: [{movementId: "m120", invoiceId: "i1", amount: "120000.00", due: "120000.00"}]})).rejects.toThrow(/cambiaron/);
        await expect(applyPayment(db, scope, {mode: "confirmMatches", sales: true, pairs: [{movementId: "m90", invoiceId: "i3", amount: "90000", due: "90000.00"}]})).rejects.toThrow(/inválido/);
        await expect(applyPayment(db, scope, {mode: "matchInvoices", sales: true})).rejects.toThrow(/vista previa/);
        await expect(applyPayment(db, scope, {mode: "confirmMatches", sales: true, pairs: Array.from({length: 501}, () => ({}))})).rejects.toThrow(/1 y 500/);
    });
});

import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { Prisma } from "@prisma/client";
import { reconcileInvoicePerceptions, RECONCILE_MAX_WRITES, IIBB_PERCEPTION_TYPE, IVA_PERCEPTION_TYPE } from "@/lib/invoice-perceptions";

// Datos sintéticos (CUIT de prueba). Base en memoria que cuenta las sentencias de escritura.
const AGENT = "30999999993";
const day = new Date("2026-10-16T00:00:00.000Z");
const d = (v: string) => new Prisma.Decimal(v);
const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => (v && typeof v === "object" && "in" in (v as object)) ? (v as { in: unknown[] }).in.includes(row[k]) : row[k] === v);

function world(n: number, simulateTrigger = false) {
    const invoices = Array.from({ length: n }, (_, i) => ({
        id: `inv${i}`, voucherCode: 1, pointOfSale: 7, number: 1000 + i, voucherDate: day, date: day,
        counterpartyDocType: 80, counterpartyDocNumber: AGENT, vatPerceptionAmount: null, iibbPerceptionAmount: null,
        otherTaxesAmount: d("100.00"), internalTaxesAmount: null, organizationId: "o", periodId: "p",
    })) as Record<string, unknown>[];
    const records: Record<string, unknown>[] = [];
    const writes = { count: 0 };
    let seq = 0;
    const tx = {
        invoice: {
            findMany: async () => invoices.map((r) => ({ ...r })),
            updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => { writes.count++; invoices.filter((r) => matches(r, where)).forEach((r) => Object.assign(r, data)); return { count: 1 }; },
        },
        taxRecord: {
            findMany: async () => records.map((r) => ({ ...r })),
            updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => { writes.count++; records.filter((r) => matches(r, where)).forEach((r) => {
                Object.assign(r, data);
                if (simulateTrigger && data.invoiceId) r.review = "PENDING";
            }); return { count: 1 }; },
            deleteMany: async ({ where }: { where: Record<string, unknown> }) => { writes.count++; for (let i = records.length - 1; i >= 0; i--) if (matches(records[i], where)) records.splice(i, 1); return { count: 1 }; },
            createMany: async ({ data }: { data: Record<string, unknown>[] }) => { writes.count++; data.forEach((r) => records.push({ id: `t${seq++}`, nature: null, voucherNumber: null, ...(simulateTrigger ? { review: "PENDING", reviewer: null } : {}), ...r })); return { count: data.length }; },
        },
        clientJurisdiction: { findMany: async () => [{ jurisdictionCode: "902", isHeadquarters: true }] },
        supplierOtherTaxesRule: { findMany: async () => [{ supplierCuit: AGENT, kind: "IIBB_PERCEPTION" }] },
    };
    return { tx: tx as never, invoices, records, writes };
}
const scope = { organizationId: "o", periodId: "p", clientId: "c", profileId: "u" };

describe("conciliación por tramos (tope de escrituras por transacción)", () => {
    it("con mucho trabajo aplica a lo sumo el tope y avisa que quedó pendiente", async () => {
        const w = world(30);
        const r = await reconcileInvoicePerceptions(w.tx, scope);
        expect(w.writes.count).toBeLessThanOrEqual(RECONCILE_MAX_WRITES);
        expect(r).toEqual({ changes: RECONCILE_MAX_WRITES, pending: true });
    });

    it("tramo a tramo converge al mismo resultado y luego no hay más cambios", async () => {
        const w = world(30);
        let rounds = 0, r;
        do { w.writes.count = 0; r = await reconcileInvoicePerceptions(w.tx, scope); rounds++; expect(w.writes.count).toBeLessThanOrEqual(RECONCILE_MAX_WRITES); } while (r.pending && rounds < 10);
        expect(r.pending).toBe(false);
        expect(w.invoices.every((i) => String(i.iibbPerceptionAmount) === "100" && String(i.otherTaxesAmount) === "0")).toBe(true);
        expect(w.records.filter((t) => t.type === IIBB_PERCEPTION_TYPE && t.fromInvoice)).toHaveLength(30);
        expect(w.records.some((t) => t.type === IVA_PERCEPTION_TYPE)).toBe(false);
        expect(await reconcileInvoicePerceptions(w.tx, scope)).toEqual({ changes: 0, pending: false });
    });

    it("las altas de un tramo van en una sola sentencia", async () => {
        const w = world(5);
        expect(await reconcileInvoicePerceptions(w.tx, scope, { maxWrites: 5 })).toEqual({ changes: 5, pending: true }); // sólo separa las 5 compras
        w.writes.count = 0;
        const r = await reconcileInvoicePerceptions(w.tx, scope);
        expect(r).toEqual({ changes: 5, pending: false });
        expect(w.writes.count).toBe(2); // altas + confirmación, una sentencia cada una
        expect(w.records.every((t) => t.invoiceId && t.jurisdictionCode === "902")).toBe(true);
    });

    it("plazo por tiempo: pasado el plazo no inicia otra escritura y queda pendiente", async () => {
        const w = world(30);
        let t = 0;
        const now = () => t;
        // Cada escritura «tarda» 1 s: con plazo de 3,5 s entran 4 (0 s, 1 s, 2 s, 3 s).
        const tx = w.tx as unknown as { invoice: { updateMany: (a: unknown) => Promise<unknown> } };
        const orig = tx.invoice.updateMany;
        tx.invoice.updateMany = async (a: unknown) => { const r = await orig(a); t += 1000; return r; };
        const r = await reconcileInvoicePerceptions(w.tx, scope, { deadlineMs: 3500, now });
        expect(r).toEqual({ changes: 4, pending: true });
    });

    it("con el plazo ya vencido igual hace una escritura (siempre avanza)", async () => {
        const w = world(3);
        let t = 0;
        const r = await reconcileInvoicePerceptions(w.tx, scope, { deadlineMs: 0, now: () => (t += 10_000) });
        expect(r).toEqual({ changes: 1, pending: true });
    });
});

it.each(["REPORTED","PENDING","REJECTED"])("vínculo ARCA con estado %s sólo recupera una informada", async review => {
    const w = world(1, true);
    Object.assign(w.invoices[0], { otherTaxesAmount:null, vatPerceptionAmount:d("100") });
    w.records.push({ id:"r", organizationId:"o", periodId:"p", type:IVA_PERCEPTION_TYPE, nature:"PERCEPTION",
        amount:d("100"), invoiceId:null, agentCuit:AGENT, voucherNumber:"000700001000", fromInvoice:false,
        importSource:"ARCA_IVA", review, updatedAt:day });
    await reconcileInvoicePerceptions(w.tx,scope);
    expect(w.records[0].invoiceId).toBe("inv0");
    // La pendiente coincide con la compra: se computa sola. La excluida no: vuelve a revisión.
    expect(w.records[0].review).toBe(review === "REJECTED" ? "PENDING" : "REPORTED");
});

it("informada por ARCA pendiente: con otro importe o decidida a mano no se computa sola", async () => {
    for (const over of [{ amount: d("90") }, { reviewer: "u" }]) {
        const w = world(1, true);
        Object.assign(w.invoices[0], { otherTaxesAmount: null, vatPerceptionAmount: d("100") });
        w.records.push({ id: "r", organizationId: "o", periodId: "p", type: IVA_PERCEPTION_TYPE, nature: "PERCEPTION",
            amount: d("100"), invoiceId: "inv0", agentCuit: AGENT, voucherNumber: "000700001000", fromInvoice: false,
            importSource: null, review: "PENDING", updatedAt: day, ...over });
        await reconcileInvoicePerceptions(w.tx, scope);
        expect(w.records.find((r) => r.id === "r")!.review).toBe("PENDING");
    }
});

describe("la percepción del comprobante se computa sin aprobación", () => {
    const setup = (amounts: string[]) => {
        const w = world(amounts.length, true);
        amounts.forEach((a, i) => Object.assign(w.invoices[i], { otherTaxesAmount: null, vatPerceptionAmount: d(a) }));
        return w;
    };
    const arca = (over: Record<string, unknown>) => ({ id: "arca", organizationId: "o", periodId: "p", type: IVA_PERCEPTION_TYPE, nature: "PERCEPTION", invoiceId: null, agentCuit: AGENT, voucherNumber: "999", fromInvoice: false, importSource: "ARCA_IVA", review: "REPORTED", updatedAt: day, date: day, ...over });
    const mine = (w: ReturnType<typeof world>) => w.records.filter((r) => r.fromInvoice).map((r) => [r.invoiceId, r.review]);

    it("nueva o ya pendiente: queda computada, y repetir no cambia nada", async () => {
        const w = setup(["100.00"]);
        await reconcileInvoicePerceptions(w.tx, scope);
        expect(mine(w)).toEqual([["inv0", "REPORTED"]]);
        w.records[0].review = "PENDING";
        expect(await reconcileInvoicePerceptions(w.tx, scope)).toEqual({ changes: 1, pending: false });
        expect(mine(w)).toEqual([["inv0", "REPORTED"]]);
        expect(await reconcileInvoicePerceptions(w.tx, scope)).toEqual({ changes: 0, pending: false });
    });

    it("lo decidido a mano no se toca", async () => {
        const w = setup(["100.00"]);
        await reconcileInvoicePerceptions(w.tx, scope);
        Object.assign(w.records[0], { review: "PENDING", reviewer: "u" });
        await reconcileInvoicePerceptions(w.tx, scope);
        expect(mine(w)).toEqual([["inv0", "PENDING"]]);
    });

    it("ARCA informó dos comprobantes sumados: vale la de ARCA y sólo se toman los otros", async () => {
        const w = setup(["100.10", "20.00", "200.20", "7.00"]);
        await reconcileInvoicePerceptions(w.tx, scope); // antes de que llegue la de ARCA
        w.records.push(arca({ amount: d("300.30") }));
        await reconcileInvoicePerceptions(w.tx, scope);
        expect(mine(w)).toEqual([["inv1", "REPORTED"], ["inv3", "REPORTED"]]);
        expect(await reconcileInvoicePerceptions(w.tx, scope)).toEqual({ changes: 0, pending: false });
    });

    it("con otra informada del agente sin cruzar, de importe igual o mayor, espera la decisión", async () => {
        const w = setup(["100.00", "500.00"]);
        w.records.push(arca({ amount: d("250.00") }));
        await reconcileInvoicePerceptions(w.tx, scope);
        expect(mine(w)).toEqual([["inv0", "PENDING"], ["inv1", "REPORTED"]]);
    });

    it("suma ambigua: no se agrupa ni se computa sola", async () => {
        const w = setup(["100.00", "200.00", "200.00"]);
        w.records.push(arca({ amount: d("300.00") }));
        await reconcileInvoicePerceptions(w.tx, scope);
        expect(mine(w)).toEqual([["inv0", "PENDING"], ["inv1", "PENDING"], ["inv2", "PENDING"]]);
    });

    it("nota de crédito: resta sola, sin mezclarse con las informadas positivas", async () => {
        const w = setup(["100.00"]);
        w.invoices[0].voucherCode = 3;
        w.records.push(arca({ amount: d("500.00") }));
        await reconcileInvoicePerceptions(w.tx, scope);
        expect(mine(w)).toEqual([["inv0", "REPORTED"]]);
        expect(String(w.records.find((r) => r.fromInvoice)!.amount)).toBe("-100");
    });

    it("IIBB: con una jurisdicción se computa; con varias queda pendiente", async () => {
        for (const [codes, review] of [[["902"], "REPORTED"], [["902", "920"], "PENDING"]] as const) {
            const w = setup(["0.00"]);
            Object.assign(w.invoices[0], { vatPerceptionAmount: null, iibbPerceptionAmount: d("50.00") });
            (w.tx as unknown as { clientJurisdiction: unknown }).clientJurisdiction = { findMany: async () => codes.map((c, i) => ({ jurisdictionCode: c, isHeadquarters: i === 0 })) };
            await reconcileInvoicePerceptions(w.tx, scope);
            expect(mine(w)).toEqual([["inv0", review]]);
        }
    });
});

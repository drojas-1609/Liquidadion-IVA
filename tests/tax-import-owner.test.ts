import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { buildTaxImportPreview, type ImportEvidence } from "@/lib/tax-import/service";
import { reconcileInvoicePerceptions } from "@/lib/invoice-perceptions";
import { cuit } from "./helpers/libro-iva-synth";

// Datos sintéticos. El archivo de ARCA no trae el CUIT del percibido.
const AGENT = cuit("3070000000");
const file = Buffer.from(`493;0;${AGENT};;2027-10-15;1;0000700000012345;100.50\n493;0;${AGENT};;2027-10-20;5;0000000000099999;20.25\n`);
type Rec = ImportEvidence["records"][number];
type Buy = ImportEvidence["purchases"][number];
const rec = (o: Partial<Rec> = {}): Rec => ({ ownClient: false, period: "10/2027", agentCuit: AGENT, number: "0000700000012345", date: "2027-10-15", amount: new Prisma.Decimal("100.50"), ...o });
const buy = (o: Partial<Buy> = {}): Buy => ({ ownClient: true, agentCuit: AGENT, pointOfSale: 7, number: 12345, date: "2027-10-15", ...o });
const run = (records: Rec[], purchases: Buy[]) => buildTaxImportPreview("PERCEPTIONS", file, { month: 10, year: 2027 }, new Map(), "p", { integerAmountsArePesos: false }, { records, purchases });

describe("Percepciones: el archivo tiene que ser del cliente elegido", () => {
    it("una percepción ya registrada en otro cliente, o de una compra suya, rechaza el archivo entero", () => {
        expect(run([rec()], []).fileErrors[0]).toMatch(/no es de este cliente: 1 de 2/);
        expect(run([], [buy({ ownClient: false })]).fileErrors[0]).toMatch(/no es de este cliente/);
    });
    it("una referencia recurrente o un importe fijo repetido en otro cliente no lo rechaza", () => {
        expect(run([rec({ date: "2027-09-15" }), rec({ number: "0000700000000001" }), rec({ amount: new Prisma.Decimal("1.00") })], [buy()]).fileErrors).toEqual([]);
    });
    it("si la compra es del cliente, vale aunque otro la tenga cargada por error", () => {
        expect(run([rec()], [buy()]).fileErrors).toEqual([]);
    });
    it("sin ninguna compra que la respalde pide confirmar el titular; con una alcanza", () => {
        expect(run([], []).ownerUnverified).toBe(true);
        expect(run([], [buy()]).ownerUnverified).toBe(false);
    });
});

describe("Percepciones: no se computan dos veces en períodos distintos", () => {
    it("mismo número e importe en otro mes queda para revisar, también si se tomó del comprobante", () => {
        for (const number of ["0000700000012345", "00007-00012345"]) {
            const p = run([rec({ ownClient: true, period: "11/2027", number })], [buy()]);
            expect(p.rows.map((r) => r.status)).toEqual(["REVIEW", "OK"]);
            expect(p.rows[0].messages[0]).toMatch(/ya computada en el período 11\/2027/);
            expect(p.importableTotal).toBe("20.25");
        }
    });
    it("referencia recurrente con otro importe se importa", () => {
        expect(run([rec({ ownClient: true, period: "09/2027", date: "2027-09-15", amount: new Prisma.Decimal("90.00") })], [buy()]).counts.OK).toBe(2);
    });
    it("compra de octubre cargada en noviembre: no se toma del comprobante si ARCA ya la informó en octubre", async () => {
        const invoice = { id: "i", voucherCode: 1, pointOfSale: 7, number: 12345, voucherDate: new Date("2027-10-15"), date: null, counterpartyDocType: 80, counterpartyDocNumber: AGENT, vatPerceptionAmount: new Prisma.Decimal("100.50"), iibbPerceptionAmount: null, otherTaxesAmount: null, internalTaxesAmount: null, period: { month: 11, year: 2027 } };
        const created = async (before: unknown[]) => {
            let n = 0;
            const tx = {
                invoice: { findMany: async () => [invoice] }, clientJurisdiction: { findMany: async () => [] }, supplierOtherTaxesRule: { findMany: async () => [] },
                taxRecord: {
                    findMany: async (q: { where: { periodId: unknown } }) => (typeof q.where.periodId === "string" ? [] : before),
                    createMany: async (q: { data: unknown[] }) => { n += q.data.length; }, updateMany: async () => ({ count: 0 }), deleteMany: async () => ({ count: 0 }),
                },
            };
            await reconcileInvoicePerceptions(tx as never, { organizationId: "o", periodId: "p11", clientId: "c", profileId: null });
            return n;
        };
        expect(await created([])).toBe(1);
        expect(await created([{ agentCuit: AGENT, voucherNumber: "0000700000012345", date: new Date("2027-10-15") }])).toBe(0);
        expect(await created([{ agentCuit: AGENT, voucherNumber: "0000700000012345", date: new Date("2027-09-15") }])).toBe(1);
    });
});

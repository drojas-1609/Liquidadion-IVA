import { describe, it, expect, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => ({
  claims: { throw: null as unknown, value: null as unknown },
  db: { current: null as unknown },
}));
vi.mock("@/lib/auth/claims", () => ({
  getAuthClaims: async () => {
    if (H.claims.throw) throw H.claims.throw;
    return H.claims.value;
  },
}));
vi.mock("@/lib/prisma", () => ({
  get default() {
    return H.db.current;
  },
}));

import { Prisma } from "@prisma/client";
import {
  freshDbMock, freshRecorder, wireDb, makeWorld, claimsFor, periodRow, closePeriodInWorld,
  SUB_OWNER_A, SUB_VIEWER_A, ORG_A, ORG_B, PERIOD_WRITE_TX_OPTIONS, type World,
} from "./_harness";
import { POST } from "@/app/api/invoices/[id]/period/route";
import { MOVE_PERIOD_MESSAGES, parseMovePeriodBody } from "@/lib/invoice-move-period";

/* eslint-disable @typescript-eslint/no-explicit-any */
// Datos sintéticos. LIMITACIÓN: el harness registra los bloqueos, no prueba concurrencia real.

let db: ReturnType<typeof freshDbMock>;
let rec: ReturnType<typeof freshRecorder>;
let world: World;

const T0 = "2026-05-11T10:00:00.000Z";
const D = (v: string) => new Prisma.Decimal(v);
const P_SRC = "p_src0000000000000000a";
const P_DST = "p_dst0000000000000000b";
const P_OTHER_CLIENT = "p_oth0000000000000000c";

function invoice(over: Record<string, unknown> = {}) {
  return {
    id: "inv_1", organizationId: ORG_A, clientId: "c_a", periodId: P_SRC, category: "PURCHASES", source: "IMPORT",
    voucherCode: 1, voucherDate: new Date("2026-05-10T00:00:00Z"), date: new Date("2026-05-10T00:00:00Z"),
    pointOfSale: 1, number: 1001, numberTo: null, counterpartyDocType: 80, counterpartyDocNumber: "30999999993",
    counterpartyName: "Proveedor SA", counterpartyVatConditionCode: 1, voucherVariant: "NONE", turivaRelationCode: null,
    taxedNetAmount: D("1000"), netWithoutVatBreakdownAmount: D("0"), totalVatAmount: D("210"), voucherTotalAmount: D("1210"),
    directComputableVatCreditAmount: D("210"), netAmount: D("1000"), vatAmount: D("210"), totalAmount: D("1210"),
    vatPerceptionAmount: null, iibbPerceptionAmount: null, otherTaxesAmount: null, internalTaxesAmount: null,
    updatedAt: new Date(T0), createdAt: new Date(T0), ...over,
  };
}

beforeEach(() => {
  db = freshDbMock();
  rec = freshRecorder();
  world = makeWorld({
    periods: [
      periodRow(P_SRC, "c_a", ORG_A, { month: 5 }),
      periodRow(P_DST, "c_a", ORG_A, { month: 6 }),
      periodRow(P_OTHER_CLIENT, "c_b", ORG_B),
    ],
  });
  world.invoices = [invoice()];
  world.invoiceVatLines = [];
  world.taxRecords = [];
  wireDb(db, world, rec);
  H.db.current = db;
  H.claims.throw = null;
  H.claims.value = claimsFor(SUB_OWNER_A);
});

const move = (body: unknown, id = "inv_1") =>
  POST(new Request(`http://localhost/api/invoices/${id}/period`, { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
const current = () => (world.invoices ?? []).find((i: any) => i.id === "inv_1");

describe("parseMovePeriodBody", () => {
  it("exige un id de período y rechaza campos de más", () => {
    expect(parseMovePeriodBody({ targetPeriodId: P_DST, expectedUpdatedAt: T0 })).toMatchObject({ ok: true });
    expect(parseMovePeriodBody({ targetPeriodId: "" })).toMatchObject({ ok: false, field: "targetPeriodId" });
    expect(parseMovePeriodBody({ targetPeriodId: P_DST, periodId: "x" })).toMatchObject({ ok: false, field: "periodId" });
    expect(parseMovePeriodBody(null)).toMatchObject({ ok: false });
  });
});

describe("POST /api/invoices/[id]/period", () => {
  it("mueve la compra: bloquea los dos períodos en orden de id, luego el comprobante; audita sin importes", async () => {
    const res = await move({ targetPeriodId: P_DST, expectedUpdatedAt: T0 });
    expect(res.status).toBe(200);
    expect((await res.json()).periodId).toBe(P_DST);
    expect(current()!.periodId).toBe(P_DST);
    const locks = rec.locks.map((l) => `${/FROM "Invoice"/.test(l.sql) ? "Invoice" : "Period"}:${l.values[0]}`);
    expect(locks).toEqual([`Period:${P_DST}`, `Period:${P_SRC}`, "Invoice:inv_1"]);
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), PERIOD_WRITE_TX_OPTIONS);
    expect(rec.audits.map((a: any) => a.action)).toEqual(["invoice.move_period"]);
    expect(JSON.stringify(rec.audits[0].metadata)).not.toMatch(/1210|30999999993|Proveedor/);
  });

  it("venta -> 422 sin escribir", async () => {
    world.invoices = [invoice({ category: "SALES" })];
    const res = await move({ targetPeriodId: P_DST, expectedUpdatedAt: T0 });
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toBe(MOVE_PERIOD_MESSAGES.onlyPurchases);
    expect(db.invoice.update).not.toHaveBeenCalled();
  });

  it("mismo período -> 422; período de otra organización -> 404", async () => {
    expect((await move({ targetPeriodId: P_SRC, expectedUpdatedAt: T0 })).status).toBe(422);
    expect((await move({ targetPeriodId: P_OTHER_CLIENT, expectedUpdatedAt: T0 })).status).toBe(404);
    expect(db.invoice.update).not.toHaveBeenCalled();
  });

  it("destino cerrado -> 409 sin escribir", async () => {
    closePeriodInWorld(world, P_DST);
    const res = await move({ targetPeriodId: P_DST, expectedUpdatedAt: T0 });
    expect(res.status).toBe(409);
    expect(db.invoice.update).not.toHaveBeenCalled();
    expect(current()!.periodId).toBe(P_SRC);
  });

  it("token viejo -> 409; VIEWER -> 403", async () => {
    expect((await move({ targetPeriodId: P_DST, expectedUpdatedAt: "2026-05-11T09:00:00.000Z" })).status).toBe(409);
    H.claims.value = claimsFor(SUB_VIEWER_A);
    expect((await move({ targetPeriodId: P_DST, expectedUpdatedAt: T0 })).status).toBe(403);
    expect(db.invoice.update).not.toHaveBeenCalled();
  });
});

import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { extractText } from "unpdf";
import { describe, expect, it } from "vitest";
import { authorize, foreignTables, RejectedError, reserve, UncertainError, type EmitDeps } from "../lib/arca-billing/emit";
import { LookupFailure } from "../lib/arca-padron/http";
import { D } from "../lib/decimal";
import { qrMatrix, qrUrl } from "../lib/arca-billing/qr";
import { amountInWords } from "../lib/arca-billing/words";
import { buildVoucher, checkIdentified, type VoucherInput } from "../lib/arca-billing/voucher";
import { plainNumber } from "../lib/arca-billing/product-types";
import { renderVoucherPdf } from "../lib/arca-billing/voucher-pdf";

const TODAY = "2026-12-23", NOW = Date.parse("2026-12-23T15:00:00Z");
const base: VoucherInput = {
    issuer: { cuit: "20-12345678-6", condition: "Responsable Inscripto" },
    receiver: { condition: 1, docType: 80, doc: "30-99999999-5", name: "Cliente Ficticio SA", address: "Calle Falsa 123" },
    kind: "FACTURA", point: 5, date: TODAY, concept: 2, service: { from: "2026-12-01", to: "2026-12-31" }, due: "2027-01-05", currency: "PES", payment: "Cuenta corriente",
    lines: [{ description: "Honorarios de diciembre", quantity: "1", price: "1000", vat: "21" }],
};
const build = (over: Partial<VoucherInput> = {}) => buildVoucher({ ...base, ...over }, TODAY);
const mono = { cuit: "20-12345678-6", condition: "Monotributo" };
const consumer = { condition: 5, docType: 99, doc: "", name: "Consumidor final", address: "" };
const abroad = { condition: 9, docType: 80, doc: "50000000016", name: "Foreign Client LLC", address: "1 Main St", country: 212, taxId: "98-7654321" };
const noVat = [{ description: "Consultoría", quantity: "2", price: "150.5" }];
const exportInvoice = { receiver: abroad, currency: "DOL", lines: noVat } as const;

describe("armado", () => {
    it.each([["1.234,56", "1234.56"], ["1.000", "1000"], ["1.234.567", "1234567"], ["1234.56", "1234.56"], ["0,5", "0.5"], ["1.5", "1.5"], ["1,2,3", "1.2,3"]])("lee %s como %s", (typed, value) => expect(plainNumber(typed)).toBe(value));
    it("elige la letra y el código según emisor, cliente y tipo", () => {
        expect(build()).toMatchObject({ letter: "A", code: 1, ws: "WSFE" });
        expect(build({ receiver: { ...base.receiver, condition: 6 } })).toMatchObject({ letter: "A" });
        expect(build({ receiver: consumer })).toMatchObject({ letter: "B", code: 6 });
        expect(build({ issuer: mono, lines: noVat })).toMatchObject({ letter: "C", code: 11 });
        expect(build({ ...exportInvoice, lines: [...noVat] })).toMatchObject({ letter: "E", code: 19, ws: "WSFEX" });
        expect(build({ issuer: mono, ...exportInvoice, lines: [...noVat] })).toMatchObject({ letter: "E" });
        expect(build({ kind: "CREDITO", associated: { code: 1, point: 5, number: 4, date: "2026-12-20" } })).toMatchObject({ code: 3 });
    });
    it("factura A suma el IVA; factura B lo saca del precio final", () => {
        const a = build({ lines: [base.lines[0], { description: "x", quantity: "3", price: "33.335", vat: "10.5" }, { description: "e", quantity: "1", price: "50", vat: "EXENTO" }] });
        expect([a.totals.net, a.totals.exempt, a.totals.vat, a.totals.total].map(String)).toEqual(["1100.01", "50", "220.5", "1370.51"]);
        const b = build({ receiver: consumer, lines: [{ description: "x", quantity: "1", price: "1210", vat: "21" }] });
        expect([b.totals.net, b.totals.vat, b.totals.total].map(String)).toEqual(["1000", "210", "1210"]);
        expect(build({ issuer: mono, lines: noVat }).totals.total.toFixed(2)).toBe("301.00");
    });
    it.each<[string, Partial<VoucherInput>, string]>([
        ["CUIT con dígito inválido", { receiver: { ...base.receiver, doc: "30-99999999-4" } }, "CUIT del cliente"],
        ["facturarse a sí mismo", { receiver: { ...base.receiver, doc: "20123456786" } }, "CUIT del cliente"],
        ["fecha fuera de los 10 días", { date: "2026-12-12" }, "10 días"],
        ["período invertido", { service: { from: "2026-12-31", to: "2026-12-01" } }, "invertido"],
        ["vencimiento anterior", { due: "2026-12-22" }, "vencimiento"],
        ["nota sin asociado", { kind: "CREDITO" }, "comprobante que corrige"],
        ["nota A contra una B", { kind: "CREDITO", associated: { code: 6, point: 5, number: 1, date: TODAY } }, "asociado"],
        ["renglón sin IVA", { lines: noVat }, "IVA de cada renglón"],
        ["monotributista con IVA", { issuer: mono }, "no discrimina IVA"],
        ["responsable inscripto sin CUIT", { receiver: { ...base.receiver, docType: 99, doc: "" } }, "CUIT"],
        ["exterior sin identificación", { receiver: { ...abroad, taxId: "" }, lines: noVat }, "identificación fiscal"],
        ["exterior sin CUIT país", { receiver: { ...abroad, doc: "" }, lines: noVat }, "cliente del exterior"],
        ["cantidad cero", { lines: [{ ...base.lines[0], quantity: "0" }] }, "cantidad"],
        ["pago en moneda extranjera con pesos", { paidInCurrency: true }, "moneda extranjera"],
    ])("rechaza %s", (_, over, message) => expect(() => build(over)).toThrow(message));
    it("nota de débito de exportación sólo contra la factura", () => {
        const associated = { code: 20, point: 5, number: 1, date: TODAY };
        expect(() => build({ ...exportInvoice, lines: [...noVat], kind: "DEBITO", associated })).toThrow("asociado");
        expect(build({ ...exportInvoice, lines: [...noVat], kind: "CREDITO", associated }).code).toBe(21);
    });
    it("identifica al consumidor final desde $ 10.000.000, medido en pesos", () => {
        const v = build({ receiver: consumer, currency: "DOL", lines: [{ description: "x", quantity: "1", price: "5000", vat: "21" }] });
        expect(() => checkIdentified(v, "1999.99")).not.toThrow();
        expect(() => checkIdentified(v, "2000")).toThrow("identificar");
    });
});

type Reply = string | Error;
function arca(replies: Record<string, Reply | Reply[]>) {
    const sent: { method: string; url: string; body: string }[] = [];
    const deps: EmitDeps = {
        environment: "homologacion", timeoutMs: 1000, nowMs: () => NOW, ticket: async (service) => ({ token: `t-${service}`, sign: "s", expiresAt: NOW + 3_600_000 }),
        fetchImpl: (async (url: string, init: RequestInit) => {
            const action = String(new Headers(init.headers).get("SOAPAction")), method = action.split("/").pop()!, ns = action.slice(0, -method.length);
            sent.push({ method, url, body: String(init.body) });
            const r = replies[method], reply = Array.isArray(r) ? r.shift() : r;
            if (reply === undefined) throw new Error(`Sin respuesta preparada para ${method}`);
            if (reply instanceof Error) throw reply;
            return new Response(`<Envelope xmlns="http://schemas.xmlsoap.org/soap/envelope/"><Body><${method}Response xmlns="${ns}"><${method}Result>${reply}</${method}Result></${method}Response></Body></Envelope>`);
        }) as typeof fetch,
    };
    return { deps, sent, body: (m: string) => sent.filter((s) => s.method === m).at(-1)!.body };
}
const CAE = "12345678901234";
const last = (n: number, code = 1) => `<PtoVta>5</PtoVta><CbteTipo>${code}</CbteTipo><CbteNro>${n}</CbteNro>`;
const granted = (n: number, code = 1) => `<FeCabResp><Cuit>20123456786</Cuit><PtoVta>5</PtoVta><CbteTipo>${code}</CbteTipo><Resultado>A</Resultado></FeCabResp><FeDetResp><FECAEDetResponse><CbteDesde>${n}</CbteDesde><CbteHasta>${n}</CbteHasta><Resultado>A</Resultado><CAE>${CAE}</CAE><CAEFchVto>20270102</CAEFchVto></FECAEDetResponse></FeDetResp>`;
const err = (code: number) => `<Errors><Err><Code>${code}</Code><Msg>Detalle</Msg></Err></Errors>`;
const stored = (over: Record<string, string> = {}) => `<ResultGet>${Object.entries({ DocTipo: "80", DocNro: "30999999995", CbteFch: "20261223", ImpTotal: "1210", ImpNeto: "1000", FchServDesde: "20261201", FchServHasta: "20261231", MonId: "PES", MonCotiz: "1", CodAutorizacion: CAE, FchVto: "20270102", ...over }).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}</ResultGet>`;
const cut = new TypeError("fetch failed");
const reservation = { number: 5, id: 0, rate: "1" };

describe("pedido de CAE", () => {
    it("reserva el siguiente número y autoriza, sólo en el ambiente de prueba", async () => {
        const a = arca({ FECompUltimoAutorizado: last(4), FECAESolicitar: granted(5) }), v = build();
        const r = await reserve(a.deps, v);
        expect(r).toEqual(reservation);
        expect(await authorize(a.deps, v, r)).toEqual({ number: 5, cae: CAE, caeDue: "20270102", rate: "1", recovered: false });
        expect(new Set(a.sent.map((s) => new URL(s.url).host))).toEqual(new Set(["wswhomo.afip.gov.ar"]));
        const body = a.body("FECAESolicitar");
        for (const part of ["<Token>t-wsfe</Token>", "<Concepto>2</Concepto>", "<ImpTotal>1210.00</ImpTotal>", "<ImpNeto>1000.00</ImpNeto>", "<AlicIva><Id>5</Id><BaseImp>1000.00</BaseImp><Importe>210.00</Importe></AlicIva>", "<CondicionIVAReceptorId>1</CondicionIVAReceptorId>"]) expect(body).toContain(part);
        expect(body).not.toContain("CanMisMonExt");
    });
    it("clase C no informa IVA", async () => {
        const a = arca({ FECAESolicitar: granted(5, 11) });
        await authorize(a.deps, build({ issuer: mono, lines: noVat }), reservation);
        expect(a.body("FECAESolicitar")).not.toContain("<Iva>");
    });
    it("moneda extranjera: cotización del último día con datos anterior a la emisión", async () => {
        const quote = (d: string) => `<ResultGet><MonId>DOL</MonId><MonCotiz>1450.5</MonCotiz><FchCotiz>${d}</FchCotiz></ResultGet>`;
        const v = build({ currency: "DOL", paidInCurrency: true });
        const a = arca({ FEParamGetCotizacion: [err(602), quote("20261221")], FECompUltimoAutorizado: last(4), FECAESolicitar: granted(5) });
        const r = await reserve(a.deps, v);
        expect(r.rate).toBe("1450.5");
        expect(a.sent.slice(0, 2).map((s) => /<FchCotiz>(\d+)/.exec(s.body)![1])).toEqual(["20261222", "20261221"]);
        await authorize(a.deps, v, r);
        expect(a.body("FECAESolicitar")).toContain("<MonId>DOL</MonId><MonCotiz>1450.5</MonCotiz><CanMisMonExt>S</CanMisMonExt>");
        await expect(reserve(arca({ FEParamGetCotizacion: quote("20261223") }).deps, v)).rejects.toThrow("INVALID_RESPONSE");
    });
    it("rechazo: informa los motivos y no reintenta", async () => {
        const a = arca({ FECAESolicitar: `<FeDetResp><FECAEDetResponse><Resultado>R</Resultado><Observaciones><Obs><Code>10192</Code><Msg>FCE</Msg></Obs></Observaciones></FECAEDetResponse></FeDetResp>` });
        await expect(authorize(a.deps, build(), reservation)).rejects.toMatchObject({ name: "RejectedError", messages: [{ code: "10192", text: "FCE" }] });
        expect(a.sent).toHaveLength(1);
    });
    it("se corta la respuesta: recupera el CAE que ARCA sí dio", async () => {
        const a = arca({ FECAESolicitar: cut, FECompConsultar: stored() });
        expect(await authorize(a.deps, build(), reservation)).toMatchObject({ cae: CAE, recovered: true });
        expect(a.sent.map((s) => s.method)).toEqual(["FECAESolicitar", "FECompConsultar"]);
    });
    it.each<[string, Reply]>([["todavía no figura", err(602)], ["tampoco contesta la consulta", cut]])("se corta y %s: queda sin confirmar, con la misma reserva", async (_, reply) => {
        const a = arca({ FECAESolicitar: cut, FECompConsultar: reply });
        const error = await authorize(a.deps, build(), reservation).catch((e) => e);
        expect(error).toBeInstanceOf(UncertainError);
        expect(error.reservation).toEqual(reservation);
        // Reintento con la reserva: ARCA dice que el número ya no es el próximo porque el primero había entrado.
        const again = arca({ FECAESolicitar: err(10016), FECompConsultar: stored() });
        expect(await authorize(again.deps, build(), error.reservation)).toMatchObject({ number: 5, recovered: true });
    });
    it("el número lo usó otro comprobante: no toma su CAE", async () => {
        for (const first of [err(10016), cut]) {
            const a = arca({ FECAESolicitar: first, FECompConsultar: stored({ ImpTotal: "999" }) });
            await expect(authorize(a.deps, build(), reservation)).rejects.toBeInstanceOf(RejectedError);
        }
    });
    it("10016 sin poder consultar queda sin confirmar, no rechazado", async () => {
        const a = arca({ FECAESolicitar: err(10016), FECompConsultar: cut });
        await expect(authorize(a.deps, build(), reservation)).rejects.toBeInstanceOf(UncertainError);
    });
    it("nota de crédito: controla en ARCA el comprobante que corrige", async () => {
        const v = build({ kind: "CREDITO", associated: { code: 1, point: 5, number: 3, date: "2026-12-20" } });
        const ok = arca({ FECompConsultar: stored({ CbteFch: "20261220" }), FECompUltimoAutorizado: last(0, 3), FECAESolicitar: granted(1, 3) });
        await authorize(ok.deps, v, await reserve(ok.deps, v));
        expect(ok.body("FECAESolicitar")).toContain("<CbtesAsoc><CbteAsoc><Tipo>1</Tipo><PtoVta>5</PtoVta><Nro>3</Nro><Cuit>20123456786</Cuit><CbteFch>20261220</CbteFch></CbteAsoc></CbtesAsoc>");
        for (const reply of [err(602), stored({ CbteFch: "20261220", DocNro: "20123456786" }), stored({ CbteFch: "20261220", MonId: "DOL" })]) await expect(reserve(arca({ FECompConsultar: reply }).deps, v)).rejects.toThrow("asociado no coincide");
    });
    it("nota sobre un comprobante de otro sistema: si ARCA no lo muestra, alcanza con que esté en las ventas; el tope cuenta lo acreditado", async () => {
        const note = (over = {}) => build({ kind: "CREDITO", associated: { code: 1, point: 9, number: 3, date: "2026-12-20" }, ...over }), inBooks = { inBooks: true, credited: D(0) };
        const pos = (consultar: Reply) => arca({ FECompConsultar: consultar, FECompUltimoAutorizado: last(0, 3), FEParamGetCotizacion: err(602) }).deps;
        for (const reply of [err(602), err(10104)]) expect(await reserve(pos(reply), note(), inBooks)).toMatchObject({ number: 1, rate: "1" });
        await expect(reserve(pos(err(602)), note({ currency: "DOL" }), inBooks)).rejects.toThrow("cotización");
        await expect(reserve(pos(cut), note(), inBooks)).rejects.toBeInstanceOf(LookupFailure);
        await expect(reserve(pos(err(602)), note(), { ...inBooks, inBooks: false })).rejects.toThrow("no coincide");
        await expect(reserve(pos(stored({ CbteFch: "20261220" })), note(), { inBooks: false, credited: D(1) })).rejects.toThrow("supera");
    });
});

describe("notas en moneda extranjera, productos y MiPyME", () => {
    const goods = { concept: 1, service: undefined, due: undefined } as const;
    const fce = { ...goods, due: "2027-02-10", fce: { cbu: "0".repeat(22), transfer: "SCA" } } as const;
    it("la nota usa la cotización de la factura y no informa cómo se cancela", async () => {
        const v = build({ currency: "DOL", paidInCurrency: true, kind: "CREDITO", associated: { code: 1, point: 5, number: 3, date: "2026-12-20" } });
        const a = arca({ FECompConsultar: stored({ CbteFch: "20261220", MonId: "DOL", MonCotiz: "1390.25" }), FECompUltimoAutorizado: last(0, 3), FECAESolicitar: granted(1, 3) });
        await authorize(a.deps, v, await reserve(a.deps, v));
        expect(a.body("FECAESolicitar")).toContain("<MonCotiz>1390.25</MonCotiz><CondicionIVAReceptorId>");
        expect(a.sent.map((s) => s.method)).not.toContain("FEParamGetCotizacion");
    });
    it("productos: sin período ni vencimiento, y se recupera tras un corte", async () => {
        const v = build(goods), a = arca({ FECAESolicitar: cut, FECompConsultar: stored({ FchServDesde: "", FchServHasta: "" }) });
        expect(await authorize(a.deps, v, reservation)).toMatchObject({ recovered: true });
        expect(a.body("FECAESolicitar")).toContain("<Concepto>1</Concepto>");
        expect(a.body("FECAESolicitar")).not.toMatch(/FchServ|FchVtoPago|Opcionales/);
    });
    it("factura MiPyME: código 201, vencimiento, CBU y transmisión", async () => {
        const v = build(fce), a = arca({ FECAESolicitar: granted(5, 201) });
        expect(v.code).toBe(201);
        expect(build({ ...fce, issuer: mono, lines: noVat }).code).toBe(211);
        await authorize(a.deps, v, reservation);
        expect(a.body("FECAESolicitar")).toContain(`<FchVtoPago>20270210</FchVtoPago>`);
        expect(a.body("FECAESolicitar")).toContain(`<Opcionales><Opcional><Id>2101</Id><Valor>${"0".repeat(22)}</Valor></Opcional><Opcional><Id>27</Id><Valor>SCA</Valor></Opcional></Opcionales></FECAEDetRequest>`);
    });
    it("notas MiPyME: contra qué van y qué informan", async () => {
        const note = (kind: "DEBITO" | "CREDITO", annuls: boolean, code: number) => build({ kind, fce: { annuls }, associated: { code, point: 5, number: 3, date: TODAY } });
        for (const [annuls, flag, due] of [[false, "N", false], [true, "S", true]] as const) {
            const a = arca({ FECAESolicitar: granted(5, 203) });
            await authorize(a.deps, note("CREDITO", annuls, 201), reservation);
            expect(a.body("FECAESolicitar")).toContain(`<Id>22</Id><Valor>${flag}</Valor>`);
            expect(a.body("FECAESolicitar").includes("FchVtoPago")).toBe(due);
        }
        expect(note("DEBITO", true, 203).code).toBe(202);
        for (const bad of [() => note("DEBITO", true, 201), () => note("CREDITO", false, 202), () => note("CREDITO", false, 1)]) expect(bad).toThrow("asociado");
    });
    it.each<[string, Partial<VoucherInput>, string]>([
        ["productos con período", { concept: 1 }, "no lleva período"],
        ["servicios sin período", { service: undefined }, "Falta el período"],
        ["productos a más de 5 días", { ...goods, date: "2026-12-17" }, "5 días"],
        ["exportar productos", { ...goods, receiver: abroad, lines: noVat }, "exportación de productos"],
        ["MiPyME sin vencimiento", { ...fce, due: undefined }, "vencimiento"],
        ["MiPyME con CBU corto", { ...fce, fce: { cbu: "123", transfer: "SCA" } }, "22 números"],
        ["MiPyME a consumidor final", { ...fce, receiver: consumer }, "con CUIT"],
        ["MiPyME a más de un día", { ...fce, date: "2026-12-25" }, "1 día"],
        ["nota MiPyME sin decir si anula", { ...fce, kind: "CREDITO", associated: { code: 201, point: 5, number: 3, date: TODAY } }, "anula"],
    ])("rechaza %s", (_, over, message) => expect(() => build(over)).toThrow(message));
    it("importe en letras", () => {
        const cases = { "1210.50": "mil doscientos diez con 50/100", "0.99": "cero con 99/100", "100.00": "cien con 00/100", "21000.00": "veintiún mil con 00/100", "1000000.00": "un millón con 00/100", "31101121.05": "treinta y un millones ciento un mil ciento veintiuno con 05/100", "2000000001001.00": "dos billones mil uno con 00/100" };
        for (const [n, words] of Object.entries(cases)) expect(amountInWords(n)).toBe(words);
    });
});

describe("factura E", () => {
    const authorized = (id: number, again = "N") => `<FEXResultAuth><Id>${id}</Id><Cuit>20123456786</Cuit><Cae>${CAE}</Cae><Cbte_tipo>19</Cbte_tipo><Punto_vta>5</Punto_vta><Cbte_nro>8</Cbte_nro><Fch_venc_Cae>20270102</Fch_venc_Cae><Resultado>A</Resultado><Reproceso>${again}</Reproceso></FEXResultAuth><FEXErr><ErrCode>0</ErrCode><ErrMsg>OK</ErrMsg></FEXErr>`;
    const replies = { FEXGetPARAM_Ctz: "<FEXResultGet><Mon_ctz>1450.5</Mon_ctz><Mon_fecha>20261222</Mon_fecha></FEXResultGet>", FEXGetLast_CMP: "<FEXResult_LastCMP><Cbte_nro>7</Cbte_nro></FEXResult_LastCMP>", FEXGetLast_ID: "<FEXResultGet><Id>41</Id></FEXResultGet>" };
    const v = build({ ...exportInvoice, lines: [...noVat] });
    it("reserva número e identificador y manda el pedido de servicios", async () => {
        const a = arca({ ...replies, FEXAuthorize: authorized(42) });
        const r = await reserve(a.deps, v);
        expect(r).toEqual({ number: 8, id: 42, rate: "1450.5" });
        expect(await authorize(a.deps, v, r)).toMatchObject({ number: 8, recovered: false });
        const body = a.body("FEXAuthorize");
        for (const part of ["<Token>t-wsfex</Token>", "<Tipo_expo>2</Tipo_expo><Permiso_existente></Permiso_existente>", "<Imp_total>301.00</Imp_total>", "<Fecha_pago>20270105</Fecha_pago>", "<Pro_qty>2</Pro_qty>", "<Cuit_pais_cliente>50000000016</Cuit_pais_cliente><Domicilio_cliente>"]) expect(body).toContain(part);
    });
    it("trae países y tipos de cliente de las tablas de ARCA", async () => {
        const list = (row: string, key: string, rows: [string, string][]) => `<FEXResultGet>${rows.map(([k, d]) => `<${row}><${key}>${k}</${key}><DST_Ds>${d}</DST_Ds></${row}>`).join("")}</FEXResultGet><FEXErr><ErrCode>0</ErrCode></FEXErr>`;
        const pais = list("ClsFEXResponse_DST_pais", "DST_Codigo", [["225", "URUGUAY"], ["203", "BRASIL"]]), cuits = list("ClsFEXResponse_DST_cuit", "DST_CUIT", [["55000000018", "URUGUAY - Persona Jurídica"], ["x", "roto"]]);
        expect(await foreignTables(arca({ FEXGetPARAM_DST_pais: pais, FEXGetPARAM_DST_CUIT: cuits }).deps, "20123456786")).toEqual({ countries: [{ code: 203, name: "BRASIL" }, { code: 225, name: "URUGUAY" }], kinds: [{ doc: "55000000018", name: "URUGUAY - Persona Jurídica" }] });
        await expect(foreignTables(arca({ FEXGetPARAM_DST_pais: pais, FEXGetPARAM_DST_CUIT: "" }).deps, "20123456786")).rejects.toThrow("INVALID_RESPONSE");
    });
    it("tras un corte reconoce el pedido por su identificador", async () => {
        const saved = (id: number) => `<FEXResultGet><Id>${id}</Id><Fecha_cbte>20261223</Fecha_cbte><Dst_cmp>212</Dst_cmp><Id_impositivo>98-7654321</Id_impositivo><Moneda_Id>DOL</Moneda_Id><Moneda_ctz>1450.5</Moneda_ctz><Imp_total>301</Imp_total><Fch_venc_Cae>20270102</Fch_venc_Cae><Cae>${CAE}</Cae></FEXResultGet><FEXErr><ErrCode>0</ErrCode></FEXErr>`;
        const r = { number: 8, id: 42, rate: "1450.5" };
        const back = arca({ FEXAuthorize: cut, FEXGetCMP: saved(42) });
        expect(await authorize(back.deps, v, r)).toMatchObject({ cae: CAE, recovered: true });
        // El WSDL usa Cbte_Tipo para autorizar y Cbte_tipo para consultar y contestar.
        expect(back.body("FEXAuthorize")).toContain("<Cbte_Tipo>19</Cbte_Tipo>");
        expect(back.body("FEXGetCMP")).toContain("<Cmp><Cbte_tipo>19</Cbte_tipo>");
        await expect(authorize(arca({ FEXAuthorize: cut, FEXGetCMP: saved(40) }).deps, v, r)).rejects.toBeInstanceOf(RejectedError);
        // La nota repite la cotización de la factura y no lleva fecha de pago.
        const note = build({ ...exportInvoice, lines: [...noVat], kind: "CREDITO", associated: { code: 19, point: 5, number: 8, date: TODAY } });
        const a = arca({ ...replies, FEXGetPARAM_Ctz: cut, FEXGetCMP: saved(42), FEXAuthorize: authorized(42).replace(">19<", ">21<") });
        await authorize(a.deps, note, await reserve(a.deps, note));
        expect(a.body("FEXAuthorize")).toContain("<Cbte_cuit>20123456786</Cbte_cuit>");
        expect(a.body("FEXAuthorize")).not.toMatch(/Fecha_pago|CanMisMonExt/);
    });
});

describe("PDF y QR", () => {
    const print = { name: "Emisor Ficticio", address: "Av. Siempre Viva 742", grossIncome: "Exento", activityStart: "2020-01-01" };
    const auth = { number: 5, cae: CAE, caeDue: "20270102", rate: "1450.5", recovered: false };
    const textOf = async (pdf: Uint8Array) => (await extractText(await PDFDocument.load(pdf).then((d) => d.save()), { mergePages: true })).text;
    it("el QR lleva el texto exacto del ejemplo de ARCA", () => {
        const url = qrUrl({ date: "2020-10-13", cuit: "30000000007", point: 10, code: 1, number: 94, total: "12100.00", currency: "DOL", rate: "65", docType: 80, doc: "20000000001", cae: "70417054367476" });
        expect(url).toBe("https://www.arca.gob.ar/fe/qr/?p=eyJ2ZXIiOjEsImZlY2hhIjoiMjAyMC0xMC0xMyIsImN1aXQiOjMwMDAwMDAwMDA3LCJwdG9WdGEiOjEwLCJ0aXBvQ21wIjoxLCJucm9DbXAiOjk0LCJpbXBvcnRlIjoxMjEwMCwibW9uZWRhIjoiRE9MIiwiY3R6Ijo2NSwidGlwb0RvY1JlYyI6ODAsIm5yb0RvY1JlYyI6MjAwMDAwMDAwMDEsInRpcG9Db2RBdXQiOiJFIiwiY29kQXV0Ijo3MDQxNzA1NDM2NzQ3Nn0=");
        // Huella de la matriz leída bien por el detector de QR de macOS el 23/12/2026.
        expect(createHash("sha256").update(qrMatrix(url).map((r) => r.map(Number).join("")).join("\n")).digest("hex")).toBe("21ff9bd30c5671da7d445df29a3a0e31ca70feded68c5ee21a5c31a316b53f04");
        expect(() => qrMatrix("a".repeat(413))).toThrow("no entra");
    });
    it("muestra lo que corresponde a cada letra", async () => {
        const a = await textOf(await renderVoucherPdf(build({ currency: "DOL", receiver: { ...base.receiver, condition: 6 } }), auth, print, "homologacion"));
        for (const s of ["FACTURA", "00005-00000005", "30-99999999-5", "IVA 21 %", "1.210,00", "Tipo de cambio: $ 1450,5", CAE, "02/01/2027", "27.618", "SIN VALIDEZ FISCAL"]) expect(a).toContain(s);
        const b = await textOf(await renderVoucherPdf(build({ receiver: consumer }), auth, print, "homologacion"));
        expect(b).toContain("IVA Contenido: $ 173,55");
        expect(b).not.toMatch(/27\.618|Neto gravado/);
    });
    it("factura MiPyME: datos y leyendas de la Ley 27.440", async () => {
        const v = build({ concept: 1, service: undefined, due: "2027-02-10", fce: { cbu: "1".repeat(22), transfer: "ADC", deliveryNotes: "R 0001-00000007" } });
        const t = (await textOf(await renderVoucherPdf(v, auth, print, "homologacion"))).replace(/\s+/g, " ");
        for (const s of ["FACTURA DE CRÉDITO", "MiPyMEs (FCE)", "1".repeat(22), "Agente de depósito colectivo", "R 0001-00000007", "10/02/2027", "Son pesos: mil doscientos diez con 00/100", "veintiún (21) días corridos", "título ejecutivo", "plena conformidad"]) expect(t).toContain(s);
        expect(t).not.toContain("Período del servicio");
    });
    it("la factura C a consumidor final no lleva IVA contenido", async () => {
        expect(await textOf(await renderVoucherPdf(build({ issuer: mono, receiver: consumer, lines: noVat }), auth, print, "homologacion"))).not.toContain("IVA Contenido");
    });
    it("imprime el logo, y si no se puede leer la factura sale igual", async () => {
        const logo = "/9j/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAAKABQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAMF/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AnAKswAB//9k=", v = build({ receiver: consumer });
        const images = (pdf: Uint8Array) => Buffer.from(pdf).toString("latin1").split("/Subtype /Image").length - 1;
        const plain = await renderVoucherPdf(v, auth, print, "homologacion"), withLogo = await renderVoucherPdf(v, auth, { ...print, logo }, "homologacion");
        expect([images(plain), images(withLogo)]).toEqual([0, 1]);
        expect(await textOf(withLogo)).toBe(await textOf(plain));
        expect(images(await renderVoucherPdf(v, auth, { ...print, logo: "/9j/AAAA" }, "homologacion"))).toBe(0);
    });
    it("reparte en hojas un detalle largo", async () => {
        const v = build({ lines: Array.from({ length: 50 }, (_, i) => ({ ...base.lines[0], description: `Renglón ${i + 1} ${"palabra ".repeat(20)}` })) });
        const pdf = await renderVoucherPdf(v, auth, print, "homologacion");
        expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThan(2);
        expect(await textOf(pdf)).toContain("Renglón 50");
    });
});

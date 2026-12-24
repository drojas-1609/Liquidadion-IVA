import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { extractText } from "unpdf";

const PORTAL = vi.hoisted(() => "eeeeeeee-0000-4000-8000-0000000000f3");
const H = vi.hoisted(() => ({ jar: new Map<string, string>(), sub: null as string | null, db: { current: null as unknown } }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/claims", () => ({ getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null) }));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));
vi.mock("@/lib/users/invitation-mailer", () => ({ sendInvitationEmail: async () => ({ status: "SENT", channel: "invite", authUserId: PORTAL }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (H.jar.has(n) ? { value: H.jar.get(n) } : undefined), delete: ({ name }: { name: string }) => H.jar.delete(name) }) }));
import { DELETE as DELETE_INVOICE } from "@/app/api/invoices/[id]/route";
import { GET as PDF } from "@/app/api/clients/[id]/billing-vouchers/[voucherId]/route";
import { POST as EMAIL } from "@/app/api/clients/[id]/billing-vouchers/[voucherId]/email/route";
import { DELETE as UNLINK, POST as INVITE } from "@/app/api/clients/[id]/mailbox/route";
import { GET as LINK_BACK } from "@/app/api/vincular-gmail/callback/route";
import { GET as LINK_INFO, POST as LINK_START } from "@/app/api/vincular-gmail/route";
import { POST as VOUCHERS } from "@/app/api/clients/[id]/billing-vouchers/route";
import { confirmation, exportTables, findOriginal, issuedViews, lastCbu, issueVoucher, parseIssueInput, portalVouchers, prepareIssue, reclassifyItem, settle, unregisteredVouchers, type IssueDeps, type IssueInput } from "@/lib/arca-billing/issue";
import { GET as PORTAL_PDF } from "@/app/api/facturacion/comprobantes/[voucherId]/route";
import { PUT as PORTAL_LOGO } from "@/app/api/facturacion/logo/route";
import { PUT as LOGO } from "@/app/api/clients/[id]/billing-logo/route";
import { POST as PORTAL_VOUCHERS } from "@/app/api/facturacion/comprobantes/route";
import { DELETE as REVOKE, POST as INVITE_CLIENT } from "@/app/api/clients/[id]/portal/route";
import { acceptPortalInvitation, hasPortalInvitation } from "@/lib/billing-portal";
import { assertNotIssued } from "@/lib/arca-billing/issued-guard";
import { chooseIssuerPoint, setIssuerEnabled, verifyIssuer } from "@/lib/arca-billing/issuer";
import { productViews, saveProduct } from "@/lib/arca-billing/products";
import { argentinaDay } from "@/lib/arca-billing/voucher";
import { loadPeriodLiquidationInput } from "@/lib/liquidation-totals";
import { loadPeriodExportData } from "@/lib/vat-export/load";
import { invoiceIssues } from "@/lib/vat-export/classification";
import { IVA_SIMPLE_FILE_NAMES, writeIvaSimpleFiles } from "@/lib/vat-export/iva-simple-csv";

/** Emisión real contra un ARCA simulado, en PostgreSQL local y con datos sintéticos. */
const url = process.env.PR17_LOCAL_PG_URL;
const local = url && /@(127\.0\.0\.1|localhost)[:/]/.test(url) ? url : null;
const ORG = "org_issue", CLIENT = "cliissue0001", SECOND = "cliissue0002", REP = "20111111112", CUIT = "20123456786";
const LOGO_JPG = "/9j/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAAKABQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAMF/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AnAKswAB//9k=";
const OWNER = "eeeeeeee-0000-4000-8000-0000000000f1", VIEWER = "eeeeeeee-0000-4000-8000-0000000000f2";
const scope = { organizationId: ORG, clientId: CLIENT }, issuer = { ...scope, targetCuit: CUIT };
const TODAY = argentinaDay(Date.now()), [YEAR, MONTH] = TODAY.split("-").map(Number), ymd = TODAY.replaceAll("-", "");
const print = { name: "EMISOR SINTETICO", address: "Calle Inventada 1", grossIncome: "901-000000-1", activityStart: "1998-05-01" };

/** Un ARCA con memoria: numera, autoriza, y puede cortar la respuesta antes o después de autorizar. */
function fakeArca() {
    const issued = new Map<string, { number: number; body: string }[]>();
    const state = { cut: null as null | "before" | "after" | "all", reject: false, asked: 0 };
    const tagOf = (s: string, name: string) => new RegExp(`<(?:\\w+:)?${name}>([^<]*)<`).exec(s)?.[1] ?? "";
    const fetchImpl = (async (target: string, init: RequestInit) => {
        expect(new URL(target).host).toBe("servicios1.afip.gov.ar");
        const action = String(new Headers(init.headers).get("SOAPAction")).replaceAll('"', ""), method = action.split("/").pop()!, ns = action.slice(0, -method.length), body = String(init.body);
        const reply = (xml: string) => new Response(`<Envelope xmlns="http://schemas.xmlsoap.org/soap/envelope/"><Body><${method}Response xmlns="${ns}"><${method}Result>${xml}</${method}Result></${method}Response></Body></Envelope>`);
        const fex = tagOf(body, "Cbte_Tipo") || tagOf(body, "Cbte_tipo"), done = issued.get(fex) ?? [];
        if (method === "FEXGetLast_CMP") return reply(`<FEXResult_LastCMP><Cbte_nro>${done.length}</Cbte_nro></FEXResult_LastCMP>`);
        if (method === "FEXGetLast_ID") return reply(`<FEXResultGet><Id>${40 + state.asked}</Id></FEXResultGet>`);
        if (method === "FEXGetPARAM_Ctz") return reply(`<FEXResultGet><Mon_ctz>1450.5</Mon_ctz></FEXResultGet>`);
        if (method === "FEXGetPARAM_DST_pais") return reply("<FEXResultGet><ClsFEXResponse_DST_pais><DST_Codigo>225</DST_Codigo><DST_Ds>URUGUAY</DST_Ds></ClsFEXResponse_DST_pais></FEXResultGet>");
        if (method === "FEXGetPARAM_DST_CUIT") return reply("<FEXResultGet><ClsFEXResponse_DST_cuit><DST_CUIT>55000000018</DST_CUIT><DST_Ds>URUGUAY - Persona Jurídica</DST_Ds></ClsFEXResponse_DST_cuit></FEXResultGet>");
        if (method === "FEXAuthorize") {
            state.asked++;
            const n = Number(tagOf(body, "Cbte_nro"));
            issued.set(fex, [...done, { number: n, body }]);
            return reply(`<FEXResultAuth><Id>${tagOf(body, "Id")}</Id><Cuit>${CUIT}</Cuit><Cbte_tipo>${fex}</Cbte_tipo><Punto_vta>8</Punto_vta><Cbte_nro>${n}</Cbte_nro><Cae>${String(n).padStart(14, "8")}</Cae><Fch_venc_Cae>${ymd}</Fch_venc_Cae><Resultado>A</Resultado></FEXResultAuth>`);
        }
        if (method === "FEXGetCMP") {
            const found = done.find((x) => x.number === Number(tagOf(body, "Cbte_nro")));
            if (!found) return reply("<FEXErr><ErrCode>1020</ErrCode><ErrMsg>No existe</ErrMsg></FEXErr>");
            return reply(`<FEXResultGet>${["Id", "Fecha_cbte", "Dst_cmp", "Id_impositivo", "Moneda_Id", "Moneda_ctz", "Imp_total"].map((t) => `<${t}>${tagOf(found.body, t)}</${t}>`).join("")}<Cae>${"8".repeat(14)}</Cae><Fch_venc_Cae>${ymd}</Fch_venc_Cae></FEXResultGet>`);
        }
        const code = tagOf(body, "CbteTipo"), list = issued.get(code) ?? [];
        if (method === "FECompUltimoAutorizado") return reply(`<PtoVta>5</PtoVta><CbteTipo>${code}</CbteTipo><CbteNro>${list.length}</CbteNro>`);
        if (state.cut === "all") throw new TypeError("fetch failed");
        if (method === "FECAESolicitar") {
            state.asked++;
            const n = Number(tagOf(body, "CbteDesde"));
            const head = (r: string) => `<FeCabResp><Cuit>${CUIT}</Cuit><PtoVta>5</PtoVta><CbteTipo>${code}</CbteTipo><Resultado>${r}</Resultado></FeCabResp>`;
            const no = (c: number, text: string) => reply(`${head("R")}<FeDetResp><FECAEDetResponse><Resultado>R</Resultado><Observaciones><Obs><Code>${c}</Code><Msg>${text}</Msg></Obs></Observaciones></FECAEDetResponse></FeDetResp>`);
            if (state.reject) return no(10999, "Motivo de prueba");
            if (state.cut === "before") throw new TypeError("fetch failed");
            if (n !== list.length + 1) return no(10016, "No es el próximo");
            issued.set(code, [...list, { number: n, body }]);
            if (state.cut === "after") throw new TypeError("fetch failed");
            return reply(`${head("A")}<FeDetResp><FECAEDetResponse><CbteDesde>${n}</CbteDesde><CbteHasta>${n}</CbteHasta><Resultado>A</Resultado><CAE>${String(n).padStart(14, "7")}</CAE><CAEFchVto>${ymd}</CAEFchVto></FECAEDetResponse></FeDetResp>`);
        }
        if (method === "FECompConsultar") {
            const n = Number(tagOf(body, "CbteNro")), found = list.find((x) => x.number === n);
            if (!found) return reply("<Errors><Err><Code>602</Code><Msg>No existe</Msg></Err></Errors>");
            const same = ["DocTipo", "DocNro", "CbteFch", "ImpTotal", "ImpNeto", "FchServDesde", "FchServHasta", "MonId", "MonCotiz"].map((t) => `<${t}>${tagOf(found.body, t)}</${t}>`).join("");
            return reply(`<ResultGet>${same}<CodAutorizacion>${String(n).padStart(14, "7")}</CodAutorizacion><FchVto>${ymd}</FchVto></ResultGet>`);
        }
        throw new Error(`método inesperado ${method}`);
    }) as typeof fetch;
    const deps: IssueDeps = { representative: REP, emit: { environment: "produccion", fetchImpl, timeoutMs: 2000, nowMs: Date.now, ticket: async () => ({ token: "t", sign: "s", expiresAt: Date.now() + 3_600_000 }) } };
    return { deps, state, issued };
}

describe.skipIf(!local)("emisión real en PostgreSQL", () => {
    const db = new PrismaClient({ datasources: { db: { url: local ?? "postgresql://x" } } });
    let arca = fakeArca(), product: Record<string, string> = {};
    const invoice = (over: Partial<IssueInput> = {}): IssueInput => ({
        id: crypto.randomUUID(), kind: "FACTURA", date: TODAY, service: { from: TODAY, to: TODAY }, due: TODAY, currency: "PES", paidInCurrency: false, payment: "Contado",
        receiver: { condition: 1, docType: 80, doc: "30-99999999-5", name: "Comprador Sintético SA", address: "Otra Calle 2" },
        lines: [{ productId: product.hotel, description: "Alojamiento 3 noches", quantity: "3", price: "1000.11" }, { productId: product.bus, description: "", quantity: "1", price: "500" }, { productId: product.tour, description: "", quantity: "2", price: "333.33" }],
        ...over,
    });
    const issue = async (input: IssueInput) => issueVoucher(scope, OWNER, input, confirmation((await prepareIssue(scope, input, REP, Date.now(), db)).voucher), arca.deps, db);
    const period = () => db.period.findFirstOrThrow({ where: { ...scope, year: YEAR, month: MONTH } });
    const wipe = async () => {
        await db.issuedVoucher.deleteMany({ where: { organizationId: ORG } });
        await db.invoice.deleteMany({ where: { organizationId: ORG } });
        await db.period.deleteMany({ where: { organizationId: ORG } });
    };
    const clean = async () => {
        await wipe();
        await db.auditLog.deleteMany({ where: { organizationId: ORG } });
        await db.client.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
        await db.profile.deleteMany({ where: { id: { in: [OWNER, VIEWER, PORTAL] } } });
    };

    beforeAll(async () => {
        H.db.current = db;
        await clean();
        await db.organization.create({ data: { id: ORG, name: "Sintética" } });
        for (const [id, role] of [[OWNER, "OWNER"], [VIEWER, "VIEWER"]] as const) {
            await db.profile.create({ data: { id, email: `${id}@example.invalid` } });
            await db.membership.create({ data: { profileId: id, organizationId: ORG, role, clientScope: "ALL" } });
        }
        for (const [id, cuit] of [[CLIENT, CUIT], [SECOND, "27333333334"]]) await db.client.create({ data: {
            id, organizationId: ORG, name: "EMISOR SINTETICO", cuit, condition: "Responsable Inscripto", iibbRegistration: "LOCAL", iibbPrincipalActivityCode: "551010",
            jurisdictions: { create: { jurisdictionCode: "901" } },
            activities: { create: [["ARCA", "551022"], ["ARCA", "492180"], ["ARCA", "791200"], ["NAES", "551010"], ["NAES", "492190"], ["NAES", "791201"]].map(([nomenclator, code]) => ({ nomenclator, code, description: `Actividad ${code}` })) as never },
        } });
        for (const s of [issuer, { ...issuer, clientId: SECOND, targetCuit: "27333333334" }]) {
            await verifyIssuer(s, OWNER, "WSFE", async () => ({ kind: "RESULT", status: "OK", points: [5] }), REP, db);
            await chooseIssuerPoint(s, OWNER, "WSFE", 5, REP, db);
        }
        for (const [name, vat, activityCode, iibbActivityCode] of [["Hotel", "21", "551022", "551010"], ["Micro", "10.5", "492180", "492190"], ["Excursión", "EXENTO", "791200", "791201"]] as const)
            await saveProduct(scope, OWNER, { name, kind: "SERVICE", vat, activityCode, iibbActivityCode, active: true }, db);
        const views = await productViews(scope, db), of = (n: string) => views.find((p) => p.name === n)!.id;
        product = { hotel: of("Hotel"), bus: of("Micro"), tour: of("Excursión") };
    }, 60_000);
    beforeEach(async () => { await wipe(); arca = fakeArca(); });
    afterAll(async () => { await clean(); await db.$disconnect(); });

    it("apagada no emite; se activa con los datos impresos completos, y pueden emitir varios clientes", async () => {
        await expect(prepareIssue(scope, invoice(), REP, Date.now(), db)).rejects.toThrow("no está activada");
        await expect(setIssuerEnabled(issuer, OWNER, "WSFE", true, { ...print, grossIncome: "" }, REP, db)).rejects.toThrow("Ingresos Brutos");
        await setIssuerEnabled(issuer, OWNER, "WSFE", true, print, REP, db);
        await setIssuerEnabled({ ...issuer, clientId: SECOND, targetCuit: "27333333334" }, OWNER, "WSFE", true, print, REP, db);
        expect(await db.billingIssuer.count({ where: { organizationId: ORG, enabled: true } })).toBe(2);
        await expect(prepareIssue(scope, invoice(), "20222222223", Date.now(), db)).rejects.toThrow("no está activada");
    });

    it("una factura con tres servicios liquida cada uno en su actividad, en IVA y en IIBB", async () => {
        const row = await issue(invoice());
        expect(row).toMatchObject({ status: "AUTHORIZED", code: 1, point: 5, number: 1, cae: "77777777777771" });
        const sale = await db.invoice.findUniqueOrThrow({ where: { id: row.invoiceId! }, include: { items: { orderBy: { position: "asc" } }, vatLines: true } });
        expect(sale.items.map((i) => [i.activityCode, i.iibbActivityCode, i.netAmount.toFixed(2), i.vatAmount.toFixed(2), i.exemptAmount.toFixed(2)])).toEqual([
            ["551022", "551010", "3000.33", "630.07", "0.00"], ["492180", "492190", "500.00", "52.50", "0.00"], ["791200", "791201", "0.00", "0.00", "666.66"],
        ]);
        expect([sale.voucherTotalAmount, sale.grossIncomeTaxBaseAmount].map(String)).toEqual(["4849.56", "4166.99"]);

        const data = (await loadPeriodExportData(db, { organizationId: ORG, periodId: sale.periodId }))!;
        const csv = writeIvaSimpleFiles(data.invoices).files.find((f) => f.name === IVA_SIMPLE_FILE_NAMES.DEBIT)!;
        const rows = Buffer.from(csv.bytes).toString("latin1").trim().split(/\r?\n/).slice(1).map((l) => l.replaceAll('"', "").split(";"));
        expect(Object.fromEntries(rows.map((r) => [r[0], [r[4], r[5], r[7]]]))).toEqual({ "551022": ["3000,33", "630,07", ""], "492180": ["500,00", "52,50", ""], "791200": ["", "", "666,66"] });

        const input = (await loadPeriodLiquidationInput(db, { organizationId: ORG, periodId: sale.periodId, clientId: CLIENT } as never))!;
        expect(input.iibbActivities!.slices.map((s) => [s.manualCode, s.base.toFixed(2)])).toEqual([["551010", "3000.33"], ["492190", "500.00"], ["791201", "666.66"]]);
    });

    it("factura E: se activa aparte, sale sin IVA y entra en Ventas en pesos como exportación; su nota la repite", async () => {
        const abroad = { condition: 9, docType: 80, doc: "55000000018", name: "Cliente Exterior SA", address: "Calle Lejana 9", country: 225, taxId: "RUT-1" };
        const input = (over: Partial<IssueInput> = {}) => invoice({ receiver: abroad, currency: "DOL", lines: [{ productId: product.hotel, description: "", quantity: "2", price: "100.5" }, { productId: product.tour, description: "", quantity: "1", price: "49.99" }], ...over });
        await expect(issue(input())).rejects.toThrow("exportación no están activadas");
        await expect(exportTables(scope, arca.deps, db)).rejects.toThrow("exportación no están activadas");
        await verifyIssuer(issuer, OWNER, "WSFEX", async () => ({ kind: "RESULT", status: "OK", points: [8] }), REP, db);
        await chooseIssuerPoint(issuer, OWNER, "WSFEX", 8, REP, db);
        await setIssuerEnabled(issuer, OWNER, "WSFEX", true, print, REP, db);
        expect(await exportTables(scope, arca.deps, db)).toEqual({ countries: [{ code: 225, name: "URUGUAY" }], kinds: [{ doc: "55000000018", name: "URUGUAY - Persona Jurídica" }] });

        const row = await issue(parseIssueInput(JSON.parse(JSON.stringify(input()))));
        expect(row).toMatchObject({ status: "AUTHORIZED", service: "WSFEX", code: 19, point: 8, number: 1, rate: "1450.5" });
        expect(arca.issued.get("19")![0].body).toContain("<Dst_cmp>225</Dst_cmp><Cliente>Cliente Exterior SA</Cliente><Cuit_pais_cliente>55000000018</Cuit_pais_cliente>");
        const sale = await db.invoice.findUniqueOrThrow({ where: { id: row.invoiceId! }, include: { items: { orderBy: { position: "asc" } }, vatLines: true } });
        // 250,99 dólares a 1450,5.
        expect([sale.voucherTotalAmount, sale.taxedNetAmount, sale.totalVatAmount, sale.grossIncomeTaxBaseAmount].map((d) => d!.toFixed(2))).toEqual(["364061.00", "364061.00", "0.00", "0.00"]);
        expect(sale).toMatchObject({ operationCode: "X", counterpartyDocType: 80, counterpartyDocNumber: "55000000018" });
        expect(sale.vatLines.map((l) => [l.vatRateCode, l.netAmount.toFixed(2)])).toEqual([[3, "364061.00"]]);
        expect(sale.items.map((i) => [i.iibbActivityCode, i.netAmount.toFixed(2)])).toEqual([["551010", "291550.50"], ["791201", "72510.50"]]);
        // Exportación: entra en IVA y no suma a Ingresos Brutos.
        const liq = (await loadPeriodLiquidationInput(db, { organizationId: ORG, periodId: sale.periodId, clientId: CLIENT } as never))!;
        expect(liq.iibbActivities!.slices.map((s) => Math.abs(s.base.toNumber()))).toEqual([0, 0]);
        const data = (await loadPeriodExportData(db, { organizationId: ORG, periodId: sale.periodId }))!;
        expect(data.invoices.flatMap((i) => invoiceIssues(i, {} as never)).map((i) => i.level)).toEqual(["INFO"]);
        expect(writeIvaSimpleFiles(data.invoices).totals.exportsTotal.toFixed(2)).toBe("364061.00");

        const note = await issue(input({ kind: "CREDITO", associatedId: row.id, receiver: { condition: 5, docType: 99, doc: "", name: "Otro", address: "" }, lines: [{ productId: product.hotel, description: "", quantity: "1", price: "50" }] }));
        expect(note).toMatchObject({ status: "AUTHORIZED", service: "WSFEX", code: 21, rate: "1450.5" });
        await expect(issue(input({ kind: "CREDITO", associatedId: row.id, lines: [{ productId: product.hotel, description: "", quantity: "1", price: "250" }] }))).rejects.toThrow("supera");
        H.sub = OWNER;
        expect((await PDF(new Request("http://localhost/x"), { params: Promise.resolve({ id: CLIENT, voucherId: row.id }) })).status).toBe(200);
        H.sub = null;
        // Apagar la exportación no toca las facturas del país.
        await setIssuerEnabled(issuer, OWNER, "WSFEX", false, null, REP, db);
        expect((await issue(invoice())).status).toBe("AUTHORIZED");
    });

    it("factura MiPyME: lleva CBU y transmisión, entra en Ventas y su nota dice si anula", async () => {
        const fce = { cbu: "11111111 11111111111111", transfer: "SCA" as const, deliveryNotes: "R 1" };
        const row = await issue(parseIssueInput(JSON.parse(JSON.stringify(invoice({ fce })))));
        expect(row).toMatchObject({ status: "AUTHORIZED", code: 201, point: 5 });
        expect(arca.issued.get("201")![0].body).toContain(`<Opcional><Id>2101</Id><Valor>${"1".repeat(22)}</Valor></Opcional><Opcional><Id>27</Id><Valor>SCA</Valor></Opcional>`);
        expect(await lastCbu(scope, db)).toBe("1".repeat(22));
        expect(await lastCbu({ ...scope, clientId: SECOND }, db)).toBe("");
        const sale = await db.invoice.findUniqueOrThrow({ where: { id: row.invoiceId! } });
        expect([sale.voucherCode, sale.voucherTotalAmount?.toFixed(2)]).toEqual([201, "4849.56"]);
        const note = (over: Partial<IssueInput> = {}) => invoice({ kind: "CREDITO", associatedId: row.id, lines: [{ productId: product.bus, description: "", quantity: "1", price: "100" }], ...over });
        await expect(issue(note())).rejects.toThrow("rechazó");
        expect(await issue(note({ annuls: false }))).toMatchObject({ status: "AUTHORIZED", code: 203 });
        expect(arca.issued.get("203")![0].body).toContain("<Opcional><Id>22</Id><Valor>N</Valor></Opcional>");
        await expect(issue(invoice({ fce: { ...fce, cbu: "123" } }))).rejects.toThrow("CBU");
        await expect(issue(invoice({ fce, receiver: { condition: 5, docType: 99, doc: "", name: "Consumidor final", address: "" } }))).rejects.toThrow("con CUIT");
    });

    it("la condición de venta sale de la lista de ARCA", () => {
        expect(parseIssueInput(invoice({ payment: "Transferencia Bancaria" })).payment).toBe("Transferencia Bancaria");
        expect(() => parseIssueInput(invoice({ payment: "Fiado" }))).toThrow("condición de venta");
    });

    it("repetir el mismo pedido no emite dos veces", async () => {
        const input = invoice(), first = await issue(input);
        const again = await issueVoucher(scope, OWNER, input, "cualquiera", arca.deps, db);
        expect(again.id).toBe(first.id);
        expect(arca.state.asked).toBe(1);
        await expect(issueVoucher(scope, OWNER, invoice(), "otra revisión", arca.deps, db)).rejects.toThrow("cambió");
    });

    it("dos pedidos a la vez: sólo uno sale", async () => {
        const results = await Promise.allSettled([issue(invoice()), issue(invoice())]);
        const rows = await db.issuedVoucher.findMany({ where: scope });
        expect(new Set(rows.map((r) => r.number)).size).toBe(rows.length);
        expect(arca.issued.get("1")!.length).toBe(rows.length);
        expect(results.filter((r) => r.status === "fulfilled").length).toBe(rows.length);
    });

    it("se corta después de autorizar: recupera el CAE; si no contesta nada, espera y no deja emitir otra", async () => {
        arca.state.cut = "after";
        expect(await issue(invoice())).toMatchObject({ status: "AUTHORIZED", number: 1, invoiceId: expect.any(String) });
        arca.state.cut = "all";
        const waiting = await issue(invoice());
        expect(waiting).toMatchObject({ status: "RESERVED", number: 2, cae: null, invoiceId: null });
        await expect(issue(invoice())).rejects.toThrow("esperando respuesta");
        expect((await issuedViews(scope, null, db)).map((v) => v.id)).toEqual([waiting.id]);
        arca.state.cut = null;
        expect(await settle(waiting, OWNER, arca.deps, db)).toMatchObject({ status: "AUTHORIZED", number: 2, invoiceId: expect.any(String) });
        expect(await db.invoice.count({ where: scope })).toBe(2);
        // Resueltos: se ven en Ventas, no en la lista de pendientes.
        expect(await issuedViews(scope, null, db)).toEqual([]);
    });

    it("rechazada: guarda el motivo, no registra venta y libera el número", async () => {
        arca.state.reject = true;
        const row = await issue(invoice());
        expect(row).toMatchObject({ status: "REJECTED", invoiceId: null });
        expect((await issuedViews(scope, row.id, db))[0].messages).toEqual([{ code: "10999", text: "Motivo de prueba" }]);
        arca.state.reject = false;
        expect(await issue(invoice())).toMatchObject({ status: "AUTHORIZED", number: 1 });
        expect(await db.invoice.count({ where: scope })).toBe(1);
    });

    it("mes cerrado: no emite; si se cierra en el medio, conserva el CAE y se registra al reabrir", async () => {
        const first = await issue(invoice()), { id } = await period();
        await db.issuedVoucher.update({ where: { id: first.id }, data: { invoiceId: null } });
        await db.invoice.delete({ where: { id: first.invoiceId! } });
        await db.period.update({ where: { id }, data: { status: "CLOSED", closedAt: new Date(), closedById: OWNER } });
        await expect(issue(invoice())).rejects.toThrow("está cerrado");
        const pending = await db.issuedVoucher.findUniqueOrThrow({ where: { id: first.id } });
        await expect(settle(pending, OWNER, null, db)).rejects.toThrow("está cerrado");
        await db.period.update({ where: { id }, data: { status: "OPEN", closedAt: null, closedById: null } });
        expect((await settle(pending, OWNER, null, db)).invoiceId).not.toBeNull();
        expect(arca.state.asked).toBe(1);
    });

    it("el cliente factura lo del mes aunque esté cerrado: sale con CAE y el estudio la registra al reabrir", async () => {
        await issue(invoice());
        const { id } = await period(), input = invoice();
        await db.period.update({ where: { id }, data: { status: "CLOSED", closedAt: new Date(), closedById: OWNER } });
        const { voucher } = await prepareIssue(scope, input, REP, Date.now(), db, true);
        const row = await issueVoucher(scope, OWNER, input, confirmation(voucher), arca.deps, db, true);
        expect(row).toMatchObject({ status: "AUTHORIZED", number: 2, invoiceId: null });
        expect(await unregisteredVouchers({ organizationId: ORG }, db)).toEqual([{ id: CLIENT, name: "EMISOR SINTETICO", count: 1 }]);
        await expect(settle(row, OWNER, null, db)).rejects.toThrow("reabrilo para registrar la venta");
        await db.period.update({ where: { id }, data: { status: "OPEN", closedAt: null, closedById: null } });
        expect((await settle(row, OWNER, null, db)).invoiceId).not.toBeNull();
        expect(await unregisteredVouchers({ organizationId: ORG }, db)).toEqual([]);
        expect(arca.state.asked).toBe(2);
    });

    it("acceso del cliente: invitado, sólo ve y corrige lo suyo, y al quitárselo deja de entrar", async () => {
        const row = await issue(invoice()), email = "cliente@example.invalid", ctx = (id: string) => ({ params: Promise.resolve({ id }) });
        const web = (method: string, body?: unknown) => new Request("http://localhost/x", { method, headers: { host: "localhost" }, ...(body ? { body: JSON.stringify(body) } : {}) });
        const invite = async (id: string, to: string) => (await INVITE_CLIENT(web("POST", { email: to }), ctx(id))).status;
        H.sub = VIEWER;
        expect(await invite(CLIENT, email)).toBe(403);
        H.sub = OWNER;
        expect(await invite(CLIENT, `${VIEWER}@example.invalid`)).toBe(409);
        expect(await invite(CLIENT, email)).toBe(201);
        expect(await invite(CLIENT, email)).toBe(409);
        expect(await invite(SECOND, email)).toBe(409);

        const identity = { sub: PORTAL, email };
        expect(await hasPortalInvitation({ sub: OWNER, email })).toBe(false);
        await acceptPortalInvitation(identity);
        await expect(acceptPortalInvitation(identity)).rejects.toThrow("No encontramos");
        expect(await invite(CLIENT, "otra@example.invalid")).toBe(409);

        H.sub = PORTAL;
        const pdf = async (id: string) => (await PORTAL_PDF(web("GET"), { params: Promise.resolve({ voucherId: id }) })).status;
        const ask = async (body: unknown) => (await PORTAL_VOUCHERS(web("POST", body))).status;
        expect(await pdf(row.id)).toBe(200);
        // Su logo sí lo cambia él.
        const logoOf = async (clientId: string) => ((await db.billingIssuer.findFirstOrThrow({ where: { clientId, service: "WSFE" } })).print as { logo?: string | null }).logo ?? null;
        expect((await PORTAL_LOGO(web("PUT", { logo: LOGO_JPG }))).status).toBe(200);
        expect([await logoOf(CLIENT), await logoOf(SECOND)]).toEqual([LOGO_JPG, null]);
        expect((await PORTAL_LOGO(web("PUT", { logo: null }))).status).toBe(200);
        expect((await LOGO(web("PUT", { logo: LOGO_JPG }), ctx(CLIENT))).status).toBe(404);
        // Las rutas del estudio no le responden, ni con su propio cliente.
        expect((await VOUCHERS(web("POST", { action: "retry", id: row.id }), ctx(CLIENT))).status).toBe(404);
        expect((await PDF(web("GET"), { params: Promise.resolve({ id: CLIENT, voucherId: row.id }) })).status).toBe(404);
        // No busca comprobantes de otros sistemas ni registra ventas.
        expect(await ask({ action: "original", original: { code: 1, point: 9, number: 44 } })).toBe(422);
        expect(await ask({ action: "retry", id: row.id })).toBe(404);
        expect(await ask({ action: "issue", confirm: "x", input: invoice({ kind: "CREDITO", associated: { code: 1, point: 9, number: 44, date: TODAY } }) })).toBe(422);
        expect((await portalVouchers(scope, db)).map((v) => [v.id, v.items])).toEqual([[row.id, []]]);
        // Lo de otro cliente no existe para él.
        await db.issuedVoucher.update({ where: { id: row.id }, data: { clientId: SECOND, invoiceId: null } });
        expect(await pdf(row.id)).toBe(404);

        H.sub = OWNER;
        expect((await REVOKE(web("DELETE"), ctx(CLIENT))).status).toBe(200);
        H.sub = PORTAL;
        expect(await pdf(row.id)).toBe(403);
        expect((await PORTAL_LOGO(web("PUT", { logo: null }))).status).toBe(403);
        const logged = JSON.stringify(await db.auditLog.findMany({ where: { organizationId: ORG, action: "client.portal" } }));
        expect(logged).toContain("revoke");
        expect(logged).not.toContain(email);
        H.sub = null;
    });

    it("si el importador la cargó antes, completa esa venta en lugar de duplicarla", async () => {
        const first = await issue(invoice());
        await db.issuedVoucher.update({ where: { id: first.id }, data: { invoiceId: null } });
        await db.invoiceItem.deleteMany({ where: { invoiceId: first.invoiceId! } });
        const again = await settle(await db.issuedVoucher.findUniqueOrThrow({ where: { id: first.id } }), OWNER, null, db);
        expect(again.invoiceId).toBe(first.invoiceId);
        expect(await db.invoiceItem.count({ where: { invoiceId: first.invoiceId! } })).toBe(3);
    });

    it("nota de crédito: mismo cliente, resta en su actividad y no supera lo facturado", async () => {
        const original = await issue(invoice());
        const note = (price: string) => invoice({ kind: "CREDITO", associatedId: original.id, receiver: { condition: 5, docType: 99, doc: "", name: "Otro", address: "" }, lines: [{ productId: product.bus, description: "", quantity: "1", price }] });
        expect(await issue(note("300"))).toMatchObject({ status: "AUTHORIZED", code: 3 });
        await expect(issue(note("5000"))).rejects.toThrow("supera");
        const { id } = await period(), sales = await db.invoice.findMany({ where: scope });
        expect(new Set(sales.map((s) => s.counterpartyDocNumber))).toEqual(new Set(["30999999995"]));
        const { iibbActivities } = (await loadPeriodLiquidationInput(db, { organizationId: ORG, periodId: id, clientId: CLIENT } as never))!;
        expect(iibbActivities!.slices.filter((s) => s.manualCode === "492190").map((s) => s.base.toFixed(2)).sort()).toEqual(["-300.00", "500.00"]);
    });

    it("nota sobre una factura de otro sistema: la toma de las ventas, no de lo que manda la pantalla", async () => {
        const first = await issue(invoice()), ref = { code: 1, point: 9, number: 44 };
        // La misma venta, como si la hubiera emitido otro sistema y la trajera el importador.
        await db.issuedVoucher.delete({ where: { id: first.id } });
        await db.invoice.update({ where: { id: first.invoiceId! }, data: { pointOfSale: 9, number: 44, numberTo: 44 } });
        expect(await findOriginal(scope, ref, arca.deps, db)).toMatchObject({ associatedId: null, inArca: false, date: TODAY, currency: "PES", total: "4849.56", receiver: { docType: 80, doc: "30999999995" } });
        await expect(findOriginal(scope, { ...ref, number: 45 }, arca.deps, db)).rejects.toThrow("No encontramos");
        const note = (price: string, over: Partial<IssueInput> = {}) => invoice({ kind: "CREDITO", associated: { ...ref, date: "2020-01-01" }, receiver: { condition: 1, docType: 80, doc: "27-33333333-4", name: "Comprador Sintético SA", address: "" }, lines: [{ productId: product.bus, description: "", quantity: "1", price }], ...over });
        const row = await issue(note("300"));
        expect(row).toMatchObject({ status: "AUTHORIZED", code: 3, point: 5 });
        const sent = arca.issued.get("3")![0].body;
        expect(sent).toContain(`<Tipo>1</Tipo><PtoVta>9</PtoVta><Nro>44</Nro><Cuit>${CUIT}</Cuit><CbteFch>${ymd}</CbteFch>`);
        expect(sent).toContain("<DocNro>30999999995</DocNro>");
        await expect(issue(note("4100"))).rejects.toThrow("supera");
        // Una emitida desde la app se reconoce aunque se busque por número.
        expect(await findOriginal(scope, { code: 3, point: 5, number: row.number }, arca.deps, db)).toMatchObject({ associatedId: row.id });
    });

    it("lo emitido no se edita ni se borra; la actividad de un renglón sí se corrige", async () => {
        const row = await issue(invoice()), ctx = { params: Promise.resolve({ id: row.invoiceId! }) };
        H.sub = OWNER;
        const sale = await db.invoice.findUniqueOrThrow({ where: { id: row.invoiceId! } });
        const del = await DELETE_INVOICE(new Request(`http://localhost/x?expectedUpdatedAt=${encodeURIComponent(sale.updatedAt.toISOString())}`, { method: "DELETE" }), ctx);
        expect(del.status).toBe(409);
        expect(JSON.stringify(await del.json())).toContain("nota de crédito");
        await expect(assertNotIssued(db, row.invoiceId!)).rejects.toThrow("no se puede modificar");
        await expect(db.invoice.delete({ where: { id: row.invoiceId! } })).rejects.toThrow();
        await reclassifyItem(scope, OWNER, row.id, 1, { activityCode: "791200", iibbActivityCode: "791201" }, db);
        expect((await issuedViews(scope, row.id, db))[0].items[1]).toMatchObject({ activityCode: "791200", iibbActivityCode: "791201" });
        await expect(reclassifyItem(scope, OWNER, row.id, 1, { activityCode: "999999", iibbActivityCode: "791201" }, db)).rejects.toThrow("actividad");
    });

    it("el PDF sale sin leyenda de prueba; sólo lectura lo baja pero no emite", async () => {
        const row = await issue(invoice());
        H.sub = VIEWER;
        const response = await PDF(new Request("http://localhost/x"), { params: Promise.resolve({ id: CLIENT, voucherId: row.id }) });
        expect(response.status).toBe(200);
        const text = (await extractText(new Uint8Array(await response.arrayBuffer()), { mergePages: true })).text;
        expect(text).toContain("77777777777771");
        expect(text).not.toMatch(/prueba|sin validez/i);
        const post = await VOUCHERS(new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ action: "preview", input: invoice() }) }), { params: Promise.resolve({ id: CLIENT }) });
        expect(post.status).toBe(403);
    });

    it("logo: lo carga el estudio, no se copia en cada comprobante y sobrevive a reactivar", async () => {
        const put = async (logo: unknown) => (await LOGO(new Request("http://localhost/x", { method: "PUT", body: JSON.stringify({ logo }) }), { params: Promise.resolve({ id: CLIENT }) })).status;
        const pdf = async (id: string) => Buffer.from(await (await PDF(new Request("http://localhost/x"), { params: Promise.resolve({ id: CLIENT, voucherId: id }) })).arrayBuffer()).toString("latin1").includes("/Subtype /Image");
        H.sub = VIEWER;
        expect(await put(LOGO_JPG)).toBe(403);
        H.sub = OWNER;
        for (const bad of ["", undefined, "iVBORw0KGgo=", "/9j/AAAA", `/9j/${"A".repeat(150_000)}`]) expect(await put(bad)).toBe(422);
        expect(await put(LOGO_JPG)).toBe(200);
        const row = await issue(invoice());
        expect(JSON.stringify((await db.issuedVoucher.findUniqueOrThrow({ where: { id: row.id } })).data)).not.toContain("logo");
        expect(await pdf(row.id)).toBe(true);
        await setIssuerEnabled(issuer, OWNER, "WSFE", false, null, REP, db);
        await setIssuerEnabled(issuer, OWNER, "WSFE", true, print, REP, db);
        expect(await pdf(row.id)).toBe(true);
        expect(await put(null)).toBe(200);
        expect(await pdf(row.id)).toBe(false);
        H.sub = null;
    });

    it("la auditoría no guarda CUIT, nombres ni importes", async () => {
        await issue(invoice());
        const logs = JSON.stringify(await db.auditLog.findMany({ where: { organizationId: ORG }, select: { action: true, metadata: true } }));
        expect(logs).toContain("billing.voucher");
        for (const secret of ["30999999995", CUIT, "Sintético", "4849"]) expect(logs).not.toContain(secret);
    });

    it("el cliente vincula su Gmail con un enlace de un solo uso y el comprobante sale una sola vez", async () => {
        const row = await issue(invoice()), ctx = { params: Promise.resolve({ id: CLIENT }) }, vctx = { params: Promise.resolve({ id: CLIENT, voucherId: row.id }) };
        const google = { scope: "openid https://www.googleapis.com/auth/gmail.send", send: 200 as number | "cut", refresh: 200, sent: [] as string[], revoked: 0 };
        vi.stubEnv("GOOGLE_MAIL_CLIENT_ID", "cliente"); vi.stubEnv("GOOGLE_MAIL_CLIENT_SECRET", "secreto"); vi.stubEnv("DRIVE_TOKEN_KEY", "ab".repeat(32));
        vi.stubGlobal("fetch", async (target: string, init?: RequestInit) => {
            const body = String(init?.body ?? "");
            if (target === "https://oauth2.googleapis.com/token") {
                if (!body.includes("grant_type=refresh_token")) return Response.json({ access_token: "a", refresh_token: "token-sintetico", scope: google.scope });
                expect(body).toContain("refresh_token=token-sintetico");
                return google.refresh === 200 ? Response.json({ access_token: "b" }) : Response.json({ error: "invalid_grant" }, { status: 400 });
            }
            if (target.endsWith("/userinfo")) return Response.json({ email: "emisor@example.invalid" });
            if (target.endsWith("/revoke")) { google.revoked++; return new Response(); }
            expect(target).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
            if (google.send === "cut") throw new TypeError("fetch failed");
            if (google.send === 200) google.sent.push(Buffer.from(JSON.parse(body).raw, "base64url").toString());
            return Response.json({}, { status: google.send });
        });
        const web = (method: string, body?: unknown, headers = {}) => new Request("http://localhost:3000/x", { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
        const mail = async (over = {}) => { const r = await EMAIL(web("POST", { id: crypto.randomUUID(), to: "comprador@example.invalid", message: "Hola, ñandú", ...over }), vctx); return { status: r.status, body: await r.json() }; };
        const invite = async () => String((await (await INVITE(web("POST"), ctx)).json()).link).split("#")[1];
        const back = async (token: string, state?: string) => {
            const started = await LINK_START(web("POST", undefined, { "x-vincular": token }));
            if (started.status !== 200) return started.status;
            const asked = new URL((await started.json()).url);
            expect([asked.host, asked.searchParams.get("scope"), asked.searchParams.get("access_type")]).toEqual(["accounts.google.com", "openid email https://www.googleapis.com/auth/gmail.send", "offline"]);
            H.jar.set("gmail_link", /gmail_link=([^;]+)/.exec(started.headers.get("set-cookie")!)![1]);
            const r = await LINK_BACK(new Request(`http://localhost:3000/x?code=c&state=${state ?? asked.searchParams.get("state")}`));
            return new URL(r.headers.get("location")!).searchParams.get("resultado");
        };
        try {
            H.sub = VIEWER;
            expect((await INVITE(web("POST"), ctx)).status).toBe(403);
            expect((await mail()).status).toBe(403);
            H.sub = OWNER;
            expect((await mail()).body.error.message).toContain("ya no está vinculado");

            const old = await invite(), token = await invite();
            H.sub = null;
            expect((await LINK_INFO(web("GET", undefined, { "x-vincular": old }))).status).toBe(404);
            expect(await (await LINK_INFO(web("GET", undefined, { "x-vincular": token }))).json()).toEqual({ client: "EMISOR SINTETICO" });
            expect(await back(token, "0".repeat(48))).toBe("enlace");
            google.scope = "openid";
            expect(await back(token)).toBe("permiso");
            google.scope = "openid https://www.googleapis.com/auth/gmail.send";
            expect(await back(token)).toBe("ok");
            expect(await back(token)).toBe(404);
            const box = await db.clientMailbox.findFirstOrThrow({ where: { clientId: CLIENT } });
            expect([box.email, box.inviteHash, box.tokenSealed!.includes("token-sintetico")]).toEqual(["emisor@example.invalid", null, false]);

            H.sub = OWNER;
            for (const to of ["", "a@b", "a@example.invalid, b@example.invalid", "a@example.invalid\r\nBcc: x@example.invalid"]) expect((await mail({ to })).status).toBe(422);
            const id = crypto.randomUUID(), done = await mail({ id });
            expect(done.body.vouchers[0].email).toMatchObject({ to: "comprador@example.invalid", status: "SENT" });
            expect((await mail({ id })).status).toBe(409);
            expect(google.sent).toHaveLength(1);
            const [text, pdf] = [...google.sent[0].matchAll(/base64\r\n\r\n([\s\S]*?)\r\n--/g)].map((m) => Buffer.from(m[1], "base64"));
            expect([text.toString(), pdf.subarray(0, 5).toString()]).toEqual(["Hola, ñandú", "%PDF-"]);
            expect(google.sent[0]).toContain('filename="factura-A-00005-00000001.pdf"');

            // Un corte no se informa como enviado ni como fallado.
            google.send = "cut";
            expect((await mail()).body.error.message).toContain("no confirmó");
            expect((await issuedViews(scope, row.id, db))[0].email!.status).toBe("SENDING");
            google.send = 429;
            expect((await mail()).body.error.message).toContain("límite");
            expect((await issuedViews(scope, row.id, db))[0].email!.status).toBe("FAILED");
            // El cliente quitó el permiso en Google: queda sin vincular.
            google.refresh = 400;
            expect((await mail()).body.error.message).toContain("enlace nuevo");
            expect(await db.clientMailbox.count({ where: { clientId: CLIENT, tokenSealed: null, email: null } })).toBe(1);
            H.sub = null;
            const again = await (async () => { H.sub = OWNER; return invite(); })();
            expect(await back(again)).toBe("ok");
            expect((await (await UNLINK(web("DELETE"), ctx)).json()).mailbox.email).toBeNull();
            expect([google.revoked, await db.clientMailbox.count({ where: { clientId: CLIENT } })]).toEqual([1, 0]);
            const audit = JSON.stringify(await db.auditLog.findMany({ where: { organizationId: ORG, action: { in: ["client.mailbox", "billing.voucher_email"] } }, select: { action: true, metadata: true } }));
            expect(audit).toContain("connected");
            expect(audit).not.toContain("@");
        } finally { H.sub = null; H.jar.clear(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
    });
});

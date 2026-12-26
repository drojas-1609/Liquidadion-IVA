import { describe, it, expect } from "vitest";
import { deflateRawSync } from "node:zlib";
import { parseMisComprobantes } from "@/lib/libro-iva-import/mis-comprobantes-csv";
import { buildImportPreview } from "@/lib/libro-iva-import/build";
import { parsePerceptionsCsv } from "@/lib/tax-import/perceptions-csv";
import { buildTaxImportPreview } from "@/lib/tax-import/service";
import { taxIdentityKey, type RegisteredTaxIdentity } from "@/lib/tax-identity";
import { Prisma } from "@prisma/client";

const reg = (period: string, amount: string, date: string): RegisteredTaxIdentity => ({ id: "x", period, amount: new Prisma.Decimal(amount), date });
import { parseRetentionsCsv } from "@/lib/tax-import/retentions-csv";
import { cuit } from "./helpers/libro-iva-synth";

/**
 * Lectores de las descargas de ARCA con muestras SINTÉTICAS que reproducen la
 * FORMA observada el 06/11/2026 (encabezados, separadores, codificación,
 * signos), nunca sus datos. Los encabezados se escriben acá a mano, de forma
 * independiente de las constantes del lector.
 */

const CLIENT = cuit("2070000003"), SELLER = cuit("3071111111"), BUYER = cuit("3070000001"), AGENT = cuit("3070000000");
const H_EMITIDOS = '"Fecha de Emisión";"Tipo de Comprobante";"Punto de Venta";"Número Desde";"Número Hasta";"Cód. Autorización";"Tipo Doc. Receptor";"Nro. Doc. Receptor";"Denominación Receptor";"Tipo Cambio";"Moneda";"Imp. Neto Gravado IVA 0%";"IVA 2,5%";"Imp. Neto Gravado IVA 2,5%";"IVA 5%";"Imp. Neto Gravado IVA 5%";"IVA 10,5%";"Imp. Neto Gravado IVA 10,5%";"IVA 21%";"Imp. Neto Gravado IVA 21%";"IVA 27%";"Imp. Neto Gravado IVA 27%";"Imp. Neto Gravado Total";"Imp. Neto No Gravado";"Imp. Op. Exentas";"Otros Tributos";"Total IVA";"Imp. Total"';
const H_RECIBIDOS = '"Fecha de Emisión";"Tipo de Comprobante";"Punto de Venta";"Número Desde";"Número Hasta";"Cód. Autorización";"Tipo Doc. Emisor";"Nro. Doc. Emisor";"Denominación Emisor";"Tipo Doc. Receptor";"Nro. Doc. Receptor";"Tipo Cambio";"Moneda";"Imp. Neto Gravado IVA 0%";"IVA 2,5%";"Imp. Neto Gravado IVA 2,5%";"IVA 5%";"Imp. Neto Gravado IVA 5%";"IVA 10,5%";"Imp. Neto Gravado IVA 10,5%";"IVA 21%";"Imp. Neto Gravado IVA 21%";"IVA 27%";"Imp. Neto Gravado IVA 27%";"Imp. Neto Gravado Total";"Imp. Neto No Gravado";"Imp. Op. Exentas";"Otros Tributos";"Total IVA";"Imp. Total"';
const rates = (r: { r21?: [string, string]; r105?: [string, string]; n0?: string }) =>
    [r.n0 ?? "", "", "", "", "", r.r105?.[1] ?? "", r.r105?.[0] ?? "", r.r21?.[1] ?? "", r.r21?.[0] ?? "", "", ""];
const emitido = (date: string, code: number, nro: number, total: string, r: Parameters<typeof rates>[0], extra: { name?: string; exempt?: string; netTotal: string; vat: string; otros?: string } ) =>
    [date, code, 4, nro, nro, "71234567890123", 80, BUYER, extra.name ?? "COMPRADOR SINTETICO SA", "1,00", "$", ...rates(r), extra.netTotal, "0,00", extra.exempt ?? "0,00", extra.otros ?? "0,00", extra.vat, total].join(";");
const recibido = (date: string, code: number, nro: number, total: string, r: Parameters<typeof rates>[0], extra: { receptor?: string; netTotal: string; vat: string; otros?: string }) =>
    [date, code, 7, nro, nro, "71234567890123", 80, SELLER, "PROVEEDOR SINTETICO SRL", 80, extra.receptor ?? CLIENT, "1,00", "$", ...rates(r), extra.netTotal, "0,00", "0,00", extra.otros ?? "0,00", extra.vat, total].join(";");
const utf8 = (lines: string[]) => new TextEncoder().encode(lines.join("\n") + "\n");
const CTX = { period: { month: 10, year: 2027 }, settings: { creditProrationMode: "NONE" as const, globalCoefficient: null, turivaIncluded: false }, existingKeys: new Set<string>(), source: "MIS_COMPROBANTES" as const };

/** ZIP de una entrada con deflate (forma de la descarga), armado en la prueba. */
function zipOne(name: string, data: Uint8Array): Uint8Array {
    const crc = (() => { let c = 0xffffffff; for (const b of data) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xffffffff) >>> 0; })();
    const comp = deflateRawSync(data); const nm = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nm.length, 26);
    const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nm.length, 28); cen.writeUInt32LE(0, 42);
    const cdOff = 30 + nm.length + comp.length; const cdLen = 46 + nm.length;
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(cdLen, 12); end.writeUInt32LE(cdOff, 16);
    return new Uint8Array(Buffer.concat([local, nm, comp, cen, nm, end]));
}

describe("Mis Comprobantes: lector de la consulta exportada como CSV", () => {
    const emitidos = utf8([
        H_EMITIDOS,
        emitido("2027-10-05", 1, 11, "2315,00", { r21: ["1000,00", "210,00"], r105: ["1000,00", "105,00"] }, { netTotal: "2000,00", vat: "315,00" }),
        emitido("2027-10-20", 3, 2, "121,00", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" }),
        emitido("2027-10-22", 6, 30, "300,00", {}, { name: "", exempt: "300,00", netTotal: "0,00", vat: "0,00" }),
    ]);

    it("ventas: NC con importes POSITIVOS restan por el código (sin doble inversión); denominación vacía queda para revisar", () => {
        const p = parseMisComprobantes(zipOne("comprobantes_consulta_csv_emitidos_1_20700000033_20271106-1630 (montos expresados en pesos).csv", emitidos), "SALES", CLIENT);
        expect(p.fileErrors).toEqual([]);
        expect(p.innerName).toMatch(/emitidos/);
        const pv = buildImportPreview({ ...CTX, category: "SALES" }, p.vouchers, p.aliquots, { fileErrors: p.fileErrors, rowNotes: p.rowNotes });
        expect(pv.rows.map((r) => r.status)).toEqual(["OK", "OK", "REVIEW"]);
        expect(pv.rows[2].messages[0]).toMatch(/Mis Comprobantes no informa la denominación/);
        expect(pv.reconciliation.importable.CONSOLIDATED.vat.toFixed(2)).toBe("294.00");
        expect(pv.rows[0].model!.vatLines.map((l) => [l.vatRateCode, l.netAmount.toFixed(2), l.vatAmount.toFixed(2)])).toEqual([["4", "1000.00", "105.00"], ["5", "1000.00", "210.00"]].map(([c, n, v]) => [Number(c), n, v]));
        expect(pv.rows[0].model!.currencyCode).toBe("PES");
    });

    it("compras: el receptor debe ser el cliente; «Otros Tributos» queda como nota (no son percepciones computables)", () => {
        const recibidos = utf8([
            H_RECIBIDOS,
            recibido("2027-10-03", 1, 31, "1240,00", { r21: ["1000,00", "210,00"] }, { netTotal: "1000,00", vat: "210,00", otros: "30,00" }),
            recibido("2027-10-04", 1, 32, "121,00", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00", receptor: cuit("2033333333") }),
        ]);
        const p = parseMisComprobantes(recibidos, "PURCHASES", CLIENT);
        expect(p.vouchers.issues.map((i) => i.message)).toEqual(["el receptor del comprobante no es el cliente del período: la consulta es de otro contribuyente"]);
        expect(p.rowNotes.get(2)?.[0]).toMatch(/Otros Tributos/);
        const pv = buildImportPreview({ ...CTX, category: "PURCHASES" }, p.vouchers, p.aliquots, { fileErrors: p.fileErrors, rowNotes: p.rowNotes });
        expect(pv.rows.find((r) => r.line === 2)!.status).toBe("OK");
        const m = pv.rows.find((r) => r.line === 2)!.model!;
        expect([m.otherTaxesAmount.toFixed(2), m.vatPerceptionAmount.toFixed(2), m.directComputableVatCreditAmount.toFixed(2)]).toEqual(["30.00", "0.00", "210.00"]);
        expect(pv.rows.find((r) => r.line === 3)!.status).toBe("ERROR");
    });

    it("sin crédito computable en la consulta: con prorrateo queda para revisar (nunca se asume)", () => {
        const recibidos = utf8([H_RECIBIDOS, recibido("2027-10-03", 1, 31, "1210,00", { r21: ["1000,00", "210,00"] }, { netTotal: "1000,00", vat: "210,00" })]);
        const p = parseMisComprobantes(recibidos, "PURCHASES", CLIENT);
        const pv = buildImportPreview({ ...CTX, category: "PURCHASES", settings: { ...CTX.settings, creditProrationMode: "DIRECT" } }, p.vouchers, p.aliquots, {});
        expect(pv.rows[0].status).toBe("REVIEW");
        expect(pv.rows[0].messages.join()).toMatch(/no informa el crédito fiscal computable/);
    });

    describe("moneda extranjera (importes del archivo en la moneda original)", () => {
        const fx = (row: string, moneda: string, rate: string) => row.replace(";1,00;$;", `;${rate};${moneda};`);
        const preview = (category: "SALES" | "PURCHASES", ...rows: string[]) => {
            const p = parseMisComprobantes(utf8([category === "SALES" ? H_EMITIDOS : H_RECIBIDOS, ...rows]), category, CLIENT);
            return buildImportPreview({ ...CTX, category }, p.vouchers, p.aliquots, { fileErrors: p.fileErrors, rowNotes: p.rowNotes }).rows;
        };
        const sale = emitido("2027-10-05", 1, 11, "121,00", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" });

        it("pasa todo a pesos con el tipo de cambio del archivo y lo informa", () => {
            const [usd, credit, eur] = preview("SALES", fx(sale, "USD", "1450,50"), fx(emitido("2027-10-06", 3, 12, "121,00", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" }), "USD", "1450,50"),
                fx(emitido("2027-10-07", 1, 13, "171,00", { r21: ["100,00", "21,00"] }, { exempt: "50,00", netTotal: "100,00", vat: "21,00" }), "EUR", "1650,1234"));
            expect([usd, credit, eur].map((r) => r.status)).toEqual(["OK", "OK", "OK"]);
            const of = (r: typeof usd) => { const m = r.model!; return [m.taxedNetAmount, m.totalVatAmount, m.exemptAmount, m.voucherTotalAmount].map((v) => v.toFixed(2)); };
            expect(of(usd)).toEqual(["145050.00", "30460.50", "0.00", "175510.50"]);
            expect(of(credit)).toEqual(of(usd));
            expect(of(eur)).toEqual(["165012.34", "34652.59", "82506.17", "282171.10"]);
            expect([usd.model!.currencyCode, usd.model!.exchangeRate.toFixed(2)]).toEqual(["PES", "1.00"]);
            expect(usd.notes.join()).toMatch(/moneda original USD con tipo de cambio 1450\.5: .*se pasaron a pesos/);
        });

        it("el centavo de redondeo se mide en la moneda original; una diferencia mayor sigue para revisar", () => {
            const [cent, more, total] = preview("SALES",
                fx(emitido("2027-10-05", 1, 11, "61,65", { r21: ["50,95", "10,70"] }, { netTotal: "50,95", vat: "10,70" }), "USD", "1500,00"),
                fx(emitido("2027-10-05", 1, 12, "61,75", { r21: ["50,95", "10,80"] }, { netTotal: "50,95", vat: "10,80" }), "USD", "1500,00"),
                fx(emitido("2027-10-05", 1, 13, "125,00", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" }), "USD", "1500,00"));
            expect([cent, more, total].map((r) => r.status)).toEqual(["OK", "REVIEW", "REVIEW"]);
            expect(cent.model!.totalVatAmount.toFixed(2)).toBe("16050.00");
            expect(total.messages.join()).toMatch(/no coincide con la suma/);
        });

        it("compras: el crédito computable también va en pesos", () => {
            const [r] = preview("PURCHASES", fx(recibido("2027-10-03", 1, 31, "121,00", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" }), "USD", "1000,00"));
            expect([r.status, r.model?.directComputableVatCreditAmount.toFixed(2), r.model?.voucherTotalAmount.toFixed(2)]).toEqual(["OK", "21000.00", "121000.00"]);
        });

        it("sin un tipo de cambio que sirva, no convierte y queda para revisar", () => {
            const rows = preview("SALES", fx(sale, "USD", "1,00"), fx(sale, "USD", "0,00"), fx(sale, "", "1500,00"), fx(sale, "$", "1500,00"));
            expect(rows.map((r) => r.status)).not.toContain("OK");
            expect(rows[0].messages.join()).toMatch(/moneda USD: no trae un tipo de cambio/);
        });
    });

    it("encabezado: el otro libro se detecta; un encabezado distinto se rechaza; no-UTF-8 se rechaza", () => {
        expect(parseMisComprobantes(emitidos, "PURCHASES", CLIENT).fileErrors[0]).toMatch(/emitidos \(ventas\): elegí el libro correcto/);
        expect(parseMisComprobantes(utf8([H_EMITIDOS.replace("Moneda", "Divisa")]), "SALES", CLIENT).fileErrors[0]).toMatch(/encabezado no coincide/);
        expect(parseMisComprobantes(new Uint8Array([0xff, 0xfe, 0x41]), "SALES", CLIENT).fileErrors[0]).toMatch(/UTF-8/);
    });
});

describe("Percepciones de IVA: descarga de ARCA (forma observada, 8 campos, sin encabezado)", () => {
    const line = (o: Partial<{ regime: string; f2: string; agent: string; inter: string; date: string; type: string; nro: string; amount: string }> = {}) =>
        [o.regime ?? "493", o.f2 ?? "0", o.agent ?? AGENT, o.inter ?? "", o.date ?? "2027-10-15", o.type ?? "1", o.nro ?? "0007000000012345", o.amount ?? "1234.56"].join(";");
    const file = (lines: string[]) => new TextEncoder().encode(lines.join("\n") + "\n");

    it("nota de crédito (tipo 3) con importe negativo: se lee negativa; negativa con otro tipo, error", () => {
        const p = parsePerceptionsCsv(file([line({ type: "3", amount: "-618.76" }), line({ nro: "0007000000012399", amount: "-10.00" })]));
        expect(p.rows.map((r) => [r.status, r.amount?.toFixed(2) ?? null])).toEqual([["OK", "-618.76"], ["ERROR", null]]);
    });

    it("lee la forma observada (punto decimal) y también la coma del diseño publicado", () => {
        const p = parsePerceptionsCsv(file([line(), line({ nro: "0007000000012346", amount: "10,50" })]));
        expect(p.fileErrors).toEqual([]);
        expect(p.rows.map((r) => [r.status, r.regimeCode, r.agentCuit, r.date, r.voucherTypeCode, r.voucherNumber, r.amount?.toFixed(2)])).toEqual([
            ["OK", 493, AGENT, "2027-10-15", 1, "0007000000012345", "1234.56"],
            ["OK", 493, AGENT, "2027-10-15", 1, "0007000000012346", "10.50"],
        ]);
    });

    it("no se infiere el campo 2 ni se aceptan datos inválidos", () => {
        const p = parsePerceptionsCsv(file([line({ f2: "1" }), line({ agent: AGENT.slice(0, 10) + String((Number(AGENT[10]) + 1) % 10) }), line({ amount: "1.234,56" }), line({ date: "2027-02-30" }), "493;0;" + AGENT + ";;2027-10-15;1;1"]));
        expect(p.rows.map((r) => r.status)).toEqual(["REVIEW", "ERROR", "ERROR", "ERROR", "ERROR"]);
        expect(p.rows[0].messages[0]).toMatch(/segundo campo/);
        expect(parsePerceptionsCsv(file(["Regimen;Cero;Cuit"])).fileErrors[0]).toMatch(/encabezado/);
    });

    it("vista previa: fecha fuera del período a revisar, ya registradas omitidas, repetidas en el archivo con error", () => {
        const f = file([line(), line({ date: "2027-09-30", nro: "0007000000000002" }), line({ nro: "0007000000000003" }), line({ nro: "0007000000000003" })]);
        const existing = new Map([[`P|493|${AGENT}|1|0007000000012345`, reg("09/2027", "1234.56", "2027-10-15")]]);
        const pv = buildTaxImportPreview("PERCEPTIONS", f, { month: 10, year: 2027 }, existing, "per", { integerAmountsArePesos: false });
        expect(pv.rows.map((r) => r.status)).toEqual(["DUPLICATE", "REVIEW", "OK", "ERROR"]);
        expect(pv.rows[0].messages[0]).toBe("ya registrada para el cliente en el período 09/2027: se omite");
        expect(pv.counts).toEqual({ OK: 1, DUPLICATE: 1, REVIEW: 1, ERROR: 1 });
        // Los pendientes quedan fuera del total importado y se informan aparte.
        expect([pv.importableTotal, pv.excludedTotal]).toEqual(["1234.56", (1234.56 + 1234.56 + 1234.56).toFixed(2)]);
        // El token cambia si cambia el estado (otra carga en el medio).
        expect(buildTaxImportPreview("PERCEPTIONS", f, { month: 10, year: 2027 }, new Map(), "per", { integerAmountsArePesos: false }).token).not.toBe(pv.token);
    });
});

describe("Retenciones de IVA con certificado: diseño del F.2051 (9 campos) y descarga de ARCA (10 campos)", () => {
    const AGENT2 = cuit("3066666666");
    const d9 = (o: Partial<Record<"tax" | "reg" | "agent" | "inter" | "date" | "type" | "nro" | "cert" | "amount", string>> = {}) =>
        [o.tax ?? "767", o.reg ?? "499", o.agent ?? AGENT2, o.inter ?? "", o.date ?? "2027-10-14", o.type ?? "6", o.nro ?? "000000000638", o.cert ?? "2027000001", o.amount ?? "3101.70"].join(";");
    const d10 = (o: Parameters<typeof d9>[0] & { extra?: string } = {}) => { const f = d9(o).split(";"); f.splice(2, 0, o.extra ?? "0"); return f.join(";"); };
    const file = (lines: string[], eol = "\n") => new TextEncoder().encode(lines.join(eol) + eol);
    const P = { month: 10, year: 2027 };
    const pv = (f: Uint8Array, existing = new Map<string, RegisteredTaxIdentity>(), integerAmountsArePesos = false) => buildTaxImportPreview("RETENTIONS", f, P, existing, "per", { integerAmountsArePesos });

    it("detecta la forma por la cantidad de campos y lee los mismos datos en ambas", () => {
        const a = parseRetentionsCsv(file([d9(), d9({ type: "5", nro: "0000000030092027", cert: "2027000002" })], "\r\n"));
        const b = parseRetentionsCsv(file([d10(), d10({ type: "5", nro: "0000000030092027", cert: "2027000002" })]));
        expect([a.layout, b.layout]).toEqual(["F2051_DESIGN", "ARCA_DOWNLOAD"]);
        const pick = (r: (typeof a.rows)[number]) => [r.status, r.taxCode, r.regimeCode, r.agentCuit, r.date, r.voucherTypeCode, r.voucherNumber, r.certificateNumber, r.amount?.toFixed(2)];
        expect(a.rows.map(pick)).toEqual(b.rows.map(pick));
        expect(a.rows.map((r) => r.status)).toEqual(["OK", "OK"]);
        expect(parseRetentionsCsv(file([d9(), d10()])).fileErrors[0]).toMatch(/distinta cantidad de campos/);
        expect(parseRetentionsCsv(file(["767;499;x"])).fileErrors[0]).toMatch(/se esperan 9 .* o 10/);
    });

    it("validaciones: impuesto de IVA, CUIT, certificado, formato del número por tipo, campo sin documentar", () => {
        const r = parseRetentionsCsv(file([
            d9({ tax: "217" }),
            d9({ agent: AGENT2.slice(0, 10) + String((Number(AGENT2[10]) + 1) % 10), cert: "2027000003" }),
            d9({ cert: "", nro: "000000000639" }),
            d9({ type: "6", nro: "0000000000639", cert: "2027000004" }),
            d9({ type: "99", cert: "2027000005" }),
        ])).rows;
        expect(r.map((x) => x.status)).toEqual(["ERROR", "ERROR", "ERROR", "REVIEW", "REVIEW"]);
        expect(r[0].messages[0]).toMatch(/767 o 216/);
        expect(r[3].messages[0]).toMatch(/formato del tipo de comprobante 6/);
        expect(parseRetentionsCsv(file([d10({ extra: "1" })])).rows[0].messages[0]).toMatch(/tercer campo/);
    });

    it("importe sin decimales: queda para revisar salvo confirmación explícita (nunca se elige la escala)", () => {
        const f = file([d9({ amount: "310170" })]);
        expect(pv(f).rows[0].status).toBe("REVIEW");
        expect(pv(f).rows[0].messages.join()).toMatch(/sin decimales/);
        const ok = pv(f, new Map(), true);
        expect([ok.rows[0].status, ok.importableTotal]).toEqual(["OK", "310170.00"]);
    });

    it("duplicados: dentro del archivo (error), con otro período del cliente y entre formatos (ya registrada)", () => {
        const inFile = pv(file([d9(), d9({ amount: "1.00" })]));
        expect(inFile.rows.map((r) => r.status)).toEqual(["OK", "ERROR"]);
        // La misma retención importada antes con la otra forma (misma clave agente + certificado).
        const existing = new Map([[`R|${AGENT2}|2027000001`, reg("10/2027", "3101.70", "2027-10-14")]]);
        expect(pv(file([d10()]), existing).rows[0].status).toBe("DUPLICATE");
        expect(pv(file([d10({ date: "2027-09-30" })]), new Map()).rows[0].status).toBe("REVIEW");
    });

    it("misma identidad con otro importe o fecha: no se descarta como duplicada, queda para revisar", () => {
        const existing = new Map([[`R|${AGENT2}|2027000001`, reg("09/2027", "3101.70", "2027-10-14")]]);
        const otherAmount = pv(file([d9({ amount: "3101.71" })]), existing).rows[0];
        expect([otherAmount.status, otherAmount.messages.join()]).toEqual(["REVIEW", expect.stringMatching(/09\/2027 con otro importe \(3101\.70\)/)]);
        const otherDate = pv(file([d9({ date: "2027-10-15" })]), existing).rows[0];
        expect([otherDate.status, otherDate.messages.join()]).toEqual(["REVIEW", expect.stringMatching(/con otra fecha \(2027-10-14\)/)]);
    });

    it("identidad por formato: el mismo certificado de OTRO agente es otra retención; una percepción nunca coincide con una retención", () => {
        const otherAgent = cuit("3077777777");
        const existing = new Map([[`R|${otherAgent}|2027000001`, reg("10/2027", "3101.70", "2027-10-14")]]);
        expect(pv(file([d9()]), existing).rows[0].status).toBe("OK");
        expect(taxIdentityKey({ nature: "RETENTION", regimeCode: 499, agentCuit: AGENT2, voucherTypeCode: 6, voucherNumber: "000000000638", certificateNumber: "2027000001", customsDocument: null }))
            .not.toBe(taxIdentityKey({ nature: "PERCEPTION", regimeCode: 499, agentCuit: AGENT2, voucherTypeCode: 6, voucherNumber: "000000000638", certificateNumber: "2027000001", customsDocument: null }));
        // Sin certificado no hay identidad (no se compara).
        expect(taxIdentityKey({ nature: "RETENTION", regimeCode: 499, agentCuit: AGENT2, voucherTypeCode: null, voucherNumber: null, certificateNumber: null, customsDocument: null })).toBeNull();
    });
});

describe("Comprobante repetido dentro de una descarga de un solo archivo (regresión hallada en la Preview)", () => {
    it("Mis Comprobantes: la primera aparición se importa con SUS alícuotas; la repetida queda con error", () => {
        const fila = emitido("2027-10-05", 1, 11, "2315,00", { r21: ["1000,00", "210,00"], r105: ["1000,00", "105,00"] }, { netTotal: "2000,00", vat: "315,00" });
        const p = parseMisComprobantes(utf8([H_EMITIDOS, fila, fila]), "SALES", CLIENT);
        const pv = buildImportPreview({ ...CTX, category: "SALES" }, p.vouchers, p.aliquots, {});
        expect(pv.rows.map((r) => r.status)).toEqual(["OK", "ERROR"]);
        expect(pv.rows[0].aliquotLines).toEqual([2, 2]);
        expect(pv.rows[1].messages).toContain("comprobante repetido en el archivo");
        expect(pv.reconciliation.importable.CONSOLIDATED.vat.toFixed(2)).toBe("315.00");
        expect(pv.reconciliation.files.orphanAliquots).toBe(0);
    });
});

describe("Documento 99 en la importación: mismas reglas que la carga manual", () => {
    const as99 = (row: string, name = "CONSUMIDOR FINAL") => { const f = row.split(";"); f[6] = "99"; f[7] = "0"; f[8] = name; return f.join(";"); };
    it("B a consumidor final sin identificar -> se importa; clase A o desde $ 10.000.000 -> para revisar", () => {
        const ok = as99(emitido("2027-10-05", 6, 40, "1210,00", { r21: ["1000,00", "210,00"] }, { netTotal: "1000,00", vat: "210,00" }));
        const classA = as99(emitido("2027-10-05", 1, 41, "1210,00", { r21: ["1000,00", "210,00"] }, { netTotal: "1000,00", vat: "210,00" }));
        const big = as99(emitido("2027-10-05", 6, 42, "10000000,00", { r21: ["8264462,81", "1735537,19"] }, { netTotal: "8264462,81", vat: "1735537,19" }));
        const p = parseMisComprobantes(utf8([H_EMITIDOS, ok, classA, big]), "SALES", CLIENT);
        const pv = buildImportPreview({ ...CTX, category: "SALES" }, p.vouchers, p.aliquots, {});
        expect(pv.rows.map((r) => r.status)).toEqual(["OK", "REVIEW", "REVIEW"]);
        expect(pv.rows[1].messages.join()).toMatch(/no es clase B o C/);
        expect(pv.rows[2].messages.join()).toMatch(/10\.000\.000/);
        expect(pv.rows[0].model?.counterpartyDocNumber).toBe("0");
    });
});

describe("Factura A anulada con nota de crédito A, sólo con importe exento (datos sintéticos)", () => {
    it("se guarda lo que informa el archivo (exento), sin recalcular IVA; el par se compensa en exento y no genera débito", () => {
        const fc = emitido("2027-10-14", 1, 7, "12345,67", {}, { exempt: "12345,67", netTotal: "0,00", vat: "0,00" });
        const nc = emitido("2027-10-14", 3, 2, "12345,67", {}, { exempt: "12345,67", netTotal: "0,00", vat: "0,00" });
        const p = parseMisComprobantes(utf8([H_EMITIDOS, fc, nc]), "SALES", CLIENT);
        const pv = buildImportPreview({ ...CTX, period: { month: 10, year: 2027 }, category: "SALES" }, p.vouchers, p.aliquots, {});
        expect(pv.rows.map((r) => r.status)).toEqual(["OK", "OK"]);
        for (const r of pv.rows) {
            expect([r.model?.taxedNetAmount.toFixed(2), r.model?.totalVatAmount.toFixed(2), r.model?.exemptAmount.toFixed(2), r.model?.voucherTotalAmount.toFixed(2), r.model?.vatLines.length])
                .toEqual(["0.00", "0.00", "12345.67", "12345.67", 0]);
            // Sin código de operación en la descarga: no se inventa (la exportación lo pedirá).
            expect(r.model?.operationCode).toBeNull();
        }
        const t = pv.reconciliation.importable.CONSOLIDATED;
        expect([t.count, t.taxedNet.toFixed(2), t.vat.toFixed(2), t.exempt.toFixed(2), t.total.toFixed(2)]).toEqual([2, "0.00", "0.00", "0.00", "0.00"]);
    });
});

describe("Importación de ventas frente a un rango de venta global diaria ya cargado", () => {
    it("un comprobante dentro del rango (mismo tipo y punto de venta) queda para revisar; fuera del rango se importa", () => {
        const inRange = emitido("2027-10-05", 6, 150, "121,00", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" });
        const outside = emitido("2027-10-05", 6, 181, "121,00", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" });
        const p = parseMisComprobantes(utf8([H_EMITIDOS, inRange, outside]), "SALES", CLIENT);
        const rangeOf = (code: number, pos: number, n: number) => (code === 6 && pos === 4 && n >= 100 && n <= 180 ? { from: 100, to: 180 } : undefined);
        const pv = buildImportPreview({ ...CTX, category: "SALES", rangeOf }, p.vouchers, p.aliquots, {});
        expect(pv.rows.map((r) => r.status)).toEqual(["REVIEW", "OK"]);
        expect(pv.rows[0].messages.join()).toMatch(/dentro del rango de venta global diaria 100–180/);
    });
});

describe("Mis Comprobantes: ventas a consumidor final sin identificar (documento 99)", () => {
    // Forma observada el 14/11/2026: Factura B, documento 99, número 0 y denominación vacía.
    const finalB = (nro: number, total: string, r: Parameters<typeof rates>[0], extra: Parameters<typeof emitido>[5]) => {
        const fields = emitido("2027-10-05", 6, nro, total, r, { ...extra, name: "" }).split(";");
        fields[6] = "99"; fields[7] = "0";
        return fields.join(";");
    };
    const file = utf8([
        H_EMITIDOS,
        finalB(1, "121,00", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" }),
        finalB(2, "300,00", {}, { exempt: "300,00", netTotal: "0,00", vat: "0,00" }),
        finalB(3, "121,01", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" }),
        finalB(4, "50,00", { n0: "50,00" }, { netTotal: "50,00", vat: "0,00" }),
        finalB(5, "300,00", {}, { netTotal: "0,00", vat: "0,00" }),
        emitido("2027-10-06", 6, 6, "121,00", { r21: ["100,00", "21,00"] }, { name: "", netTotal: "100,00", vat: "21,00" }),
    ]);
    const preview = (consumerFinalLegend: boolean, category: "SALES" | "PURCHASES" = "SALES") => {
        const p = parseMisComprobantes(file, "SALES", CLIENT);
        return buildImportPreview({ ...CTX, category, consumerFinalLegend }, p.vouchers, p.aliquots, { fileErrors: p.fileErrors, rowNotes: p.rowNotes });
    };

    it("sin confirmación quedan para revisar, con la sugerencia como motivo", () => {
        const pv = preview(false);
        expect(pv.rows.map((r) => r.status)).toEqual(["REVIEW", "REVIEW", "REVIEW", "REVIEW", "REVIEW", "REVIEW"]);
        expect(pv.rows[0].messages).toEqual(["la consulta de Mis Comprobantes no informa la denominación de la contraparte (documento 99): se puede aplicar la leyenda «CONSUMIDOR FINAL»"]);
        expect(pv.rows[0].name).toBe("");
    });

    it("con la leyenda sólo se completa la denominación: importes y alícuotas son los del archivo", () => {
        const pv = preview(true);
        // La fila 3 (diferencia de total) se importa con observación.
        expect(pv.rows.map((r) => r.status)).toEqual(["OK", "REVIEW", "OK", "REVIEW", "REVIEW", "REVIEW"]);
        expect(pv.rows[0].name).toBe("CONSUMIDOR FINAL");
        expect(pv.rows[0].notes.join(" ")).toMatch(/«CONSUMIDOR FINAL» aplicada por confirmación/);
        expect(pv.rows[0].model!.vatLines.map((l) => [l.vatRateCode, l.netAmount.toFixed(2), l.vatAmount.toFixed(2)])).toEqual([[5, "100.00", "21.00"]]);
        expect(pv.rows[0].model!.voucherTotalAmount.toFixed(2)).toBe("121.00");
        expect(pv.reconciliation.statusCounts).toEqual({ OK: 2, DUPLICATE: 0, REVIEW: 4, ERROR: 0 });
    });

    it("no cierra filas por inferencia: exenta sin código y neto al 0 % siguen pendientes; la diferencia de total entra con observación", () => {
        const pv = preview(true);
        expect(pv.rows[1].messages).toEqual(["venta B exenta o no gravada según la consulta de Mis Comprobantes (sin IVA): falta el código de operación, que la consulta no informa"]);
        expect(pv.rows[2].messages).toEqual([]);
        expect(pv.rows[2].observation).toMatch(/el total informado por ARCA es 121\.01 y la suma de sus componentes 121\.00 \(diferencia 0\.01\)/);
        expect(pv.rows[3].messages.join(" ")).toMatch(/0 %.*código de operación/);
        // Sin exento ni no gravado que expliquen el total, falta información.
        expect(pv.rows[4].messages.join(" ")).toMatch(/venta B sin detalle de alícuotas: no se puede determinar el débito fiscal/);
    });

    it("no toca a un receptor identificado sin denominación ni a las compras", () => {
        expect(preview(true).rows[5].messages).toEqual(["la consulta de Mis Comprobantes no informa la denominación de la contraparte: completarla antes de importar"]);
        expect(preview(true).rows[5].name).toBe("");
    });
});

describe("Mis Comprobantes: correcciones elegidas en la app para las filas pendientes", () => {
    // Datos sintéticos; reproducen los tres motivos observados: venta B exenta sin
    // código de operación, diferencia de redondeo y neto gravado al 0 % sin código.
    const file = utf8([
        H_EMITIDOS,
        emitido("2027-10-05", 6, 1, "300,00", {}, { exempt: "300,00", netTotal: "0,00", vat: "0,00" }),
        emitido("2027-10-05", 6, 2, "121,01", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" }),
        emitido("2027-10-05", 6, 3, "120,98", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" }),
        emitido("2027-10-05", 6, 4, "50,00", { n0: "50,00" }, { netTotal: "50,00", vat: "0,00" }),
        emitido("2027-10-05", 1, 5, "9121,00", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" }),
    ]);
    const preview = (corrections?: Parameters<typeof buildImportPreview>[0]["corrections"]) => {
        const p = parseMisComprobantes(file, "SALES", CLIENT);
        return buildImportPreview({ ...CTX, category: "SALES", corrections }, p.vouchers, p.aliquots, { fileErrors: p.fileErrors, rowNotes: p.rowNotes });
    };

    it("sin correcciones: las diferencias de centavos entran con observación; la de $ 9.000 supera el tope y queda pendiente", () => {
        const pv = preview();
        expect(pv.rows.map((r) => r.status)).toEqual(["REVIEW", "OK", "OK", "REVIEW", "REVIEW"]);
        expect(pv.rows[4].messages).toEqual(["el total informado 9121.00 no coincide con la suma de sus componentes 121.00 (diferencia 9000.00): supera el tope de 1.00 para Mis Comprobantes, que no detalla todos los tributos; corregí los importes de la línea o importala desde el Libro IVA Digital"]);
        expect(pv.rows[4].observation).toBeNull();
    });

    it("tope de Mis Comprobantes: hasta $ 1,00 entra con observación; más, queda pendiente", () => {
        const rows = (total: string) => {
            const f = utf8([H_EMITIDOS, emitido("2027-10-05", 6, 9, total, { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" })]);
            const p = parseMisComprobantes(f, "SALES", CLIENT);
            return buildImportPreview({ ...CTX, category: "SALES" }, p.vouchers, p.aliquots, { fileErrors: p.fileErrors, rowNotes: p.rowNotes }).rows[0];
        };
        expect(rows("122,00").status).toBe("OK");
        expect(rows("122,00").observation).toMatch(/\(diferencia 1\.00\)/);
        expect(rows("122,01").status).toBe("REVIEW");
    });

    it("la diferencia de total (en ambos sentidos) se importa guardando el total calculado, con observación", () => {
        const pv = preview({ acceptRounding: true });
        expect(pv.rows[1].status).toBe("OK");
        expect(pv.rows[1].model!.voucherTotalAmount.toFixed(2)).toBe("121.00");
        expect(pv.rows[1].observation).toBe("Importado con diferencia: el total informado por ARCA es 121.01 y la suma de sus componentes 121.00 (diferencia 0.01); se guardó la suma de componentes.");
        // −0,02 también está dentro de la tolerancia acordada.
        expect(pv.rows[2].status).toBe("OK");
        expect(pv.rows[2].model!.voucherTotalAmount.toFixed(2)).toBe("121.00");
    });

    it("con diferencia mayor a $ 0,02 también se importa, con observación", () => {
        const wide = utf8([H_EMITIDOS, emitido("2027-10-05", 6, 9, "121,03", { r21: ["100,00", "21,00"] }, { netTotal: "100,00", vat: "21,00" })]);
        const p = parseMisComprobantes(wide, "SALES", CLIENT);
        const pv = buildImportPreview({ ...CTX, category: "SALES", corrections: { acceptRounding: true } }, p.vouchers, p.aliquots, { fileErrors: p.fileErrors, rowNotes: p.rowNotes });
        expect(pv.rows[0].status).toBe("OK");
        expect(pv.rows[0].observation).toMatch(/\(diferencia 0\.03\)/);
    });

    it("asigna sólo el código de operación elegido a la venta exenta y al neto 0 %", () => {
        const pv = preview({ exemptSaleOperationCode: "E", zeroRateOperationCode: "N" });
        expect(pv.rows[0].status).toBe("OK");
        expect(pv.rows[0].model!.operationCode).toBe("E");
        expect(pv.rows[0].notes.join(" ")).toMatch(/código de operación E asignado en la app/);
        expect(pv.rows[3].status).toBe("OK");
        expect(pv.rows[3].notes.join(" ")).toMatch(/código de operación N asignado en la app al neto gravado al 0 %/);
        // La diferencia de total entra igual, con su observación.
        expect(pv.rows[1].status).toBe("OK");
        expect(pv.rows[1].observation).toMatch(/diferencia 0\.01/);
    });

    it("corrige importes de cabecera de una línea elegida y deja constancia", () => {
        const before = preview();
        const line = before.rows[4].line;
        expect(before.rows[4].status).toBe("REVIEW");
        const pv = preview({ lineAmounts: { [String(line)]: { otherTaxes: "9000.00" } } });
        expect(pv.rows[4].status).toBe("OK");
        expect(pv.rows[4].model!.voucherTotalAmount.toFixed(2)).toBe("9121.00");
        expect(pv.rows[4].notes.join(" ")).toMatch(/importes corregidos en la app/);
        expect(pv.rows[4].observation).toBeNull();
        // Las demás líneas no cambian.
        expect(pv.rows.slice(0, 4).map((r) => r.status)).toEqual(before.rows.slice(0, 4).map((r) => r.status));
    });
});

it("ARCA admite referencias de percepciones recurrentes y omite la reimportación mensual", async () => {
    const { registeredTaxIdentities } = await import("@/lib/tax-identity");
    const period={year:2027,month:10};
    const AGENT2=cuit("3066666666");
    const csv=Buffer.from("493;0;"+AGENT2+";;2027-10-12;5;0000000000123456;250.90");
    const prior={id:"old",nature:"PERCEPTION",agentCuit:AGENT2,regimeCode:493,voucherTypeCode:5,voucherNumber:"0000000000123456",date:new Date("2027-09-12"),period:{year:2027,month:9},amount:new Prisma.Decimal("199.00")};
    const records=[prior];
    const db={taxRecord:{findMany:async()=>records}};
    const preview=async()=>buildTaxImportPreview("PERCEPTIONS",csv,period,await registeredTaxIdentities(db as never,{organizationId:"o",clientId:"c"},["PERCEPTION"],period),"p",{integerAmountsArePesos:true});
    expect((await preview()).importableTotal).toBe("250.90");
    records.push({...prior,id:"new",period,date:new Date("2027-10-12"),amount:new Prisma.Decimal("250.90")});
    expect((await preview()).counts.DUPLICATE).toBe(1);
});

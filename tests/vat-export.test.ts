import { describe, it, expect } from "vitest";
import { inflateRawSync, crc32 as nodeCrc32 } from "node:zlib";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { parseLidFile } from "@/lib/libro-iva-import/format";
import { buildImportPreview } from "@/lib/libro-iva-import/build";
import { computeLiquidation, type InvoiceForCalc } from "@/lib/liquidation-calc";
import { writeLidFiles, LID_FILE_NAMES } from "@/lib/vat-export/lid-writer";
import { writeIvaSimpleFiles, IVA_SIMPLE_FILE_NAMES } from "@/lib/vat-export/iva-simple-csv";
import { writeF2051Files, F2051_FILE_NAMES } from "@/lib/vat-export/f2051-csv";
import { buildPackage, periodExportIssues } from "@/lib/vat-export/package";
import { buyerTypeFromVatCondition, invoiceIssues } from "@/lib/vat-export/classification";
import { lidAmount, lidText, ExportFormatError, csvAmount } from "@/lib/vat-export/text";
import { writeZip } from "@/lib/vat-export/zip";
import type { ExportInvoice, ExportTaxRecord } from "@/lib/vat-export/types";
import { cuit } from "./helpers/libro-iva-synth";

/** Datos 100 % sintéticos. */
const D = (v: string | number) => new Prisma.Decimal(v);
const CUIT_A = cuit("3071111111");
const CUIT_B = cuit("2033333333");
const CUIT_AGENT = cuit("3070000000");

let seq = 0;
function line(rate: number, net: string, vat: string, alloc = "NOT_APPLICABLE", computable: string | null = null) {
    return { vatRateCode: rate, netAmount: D(net), vatAmount: D(vat), creditAllocation: alloc, computableVatAmount: computable === null ? null : D(computable) };
}
function inv(p: Partial<ExportInvoice> & Pick<ExportInvoice, "category" | "voucherCode">): ExportInvoice {
    const lines = p.vatLines ?? [];
    const taxed = lines.reduce((s, l) => s.plus(l.netAmount), D(0));
    const vat = lines.reduce((s, l) => s.plus(l.vatAmount), D(0));
    const base: ExportInvoice = {
        id: `inv${++seq}`,
        pointOfSale: 3,
        number: seq,
        numberTo: null,
        voucherDate: "2027-01-15",
        counterpartyDocType: 80,
        counterpartyDocNumber: CUIT_A,
        counterpartyName: "PROVEEDOR SINTETICO SA",
        counterpartyVatConditionCode: null,
        currencyCode: "PES",
        exchangeRate: D(1),
        taxedNetAmount: taxed,
        totalVatAmount: vat,
        directComputableVatCreditAmount: p.category === "PURCHASES" ? lines.reduce((s, l) => s.plus(l.computableVatAmount ?? 0), D(0)) : D(0),
        netWithoutVatBreakdownAmount: D(0),
        nonTaxedAmount: D(0),
        exemptAmount: D(0),
        vatPerceptionAmount: D(0),
        nationalPerceptionAmount: D(0),
        iibbPerceptionAmount: D(0),
        municipalPerceptionAmount: D(0),
        internalTaxesAmount: D(0),
        otherTaxesAmount: D(0),
        voucherTotalAmount: D(0),
        turivaRefundAmount: D(0),
        lidSection: "GENERAL",
        operationCode: null,
        activityCode: p.category === "SALES" ? "620100" : null,
        saleOperationType: p.category === "SALES" ? "GOODS_SERVICES" : null,
        buyerType: null,
        purchaseCreditConcept: p.category === "PURCHASES" ? "GOODS" : null,
        dationInPayment: false,
        vatLines: lines,
        ...p,
    };
    const total = [base.taxedNetAmount, base.totalVatAmount, base.netWithoutVatBreakdownAmount, base.nonTaxedAmount, base.exemptAmount, base.vatPerceptionAmount, base.nationalPerceptionAmount, base.iibbPerceptionAmount, base.municipalPerceptionAmount, base.internalTaxesAmount, base.otherTaxesAmount]
        .reduce<Prisma.Decimal>((s, v) => s.plus(v ?? 0), D(0));
    return { ...base, voucherTotalAmount: p.voucherTotalAmount ?? total };
}

const SETTINGS = { creditProrationMode: "NONE", turivaIncluded: false } as const;

describe("neto al 0 % en la apertura", () => {
    const zero = (over: Partial<ExportInvoice> = {}) => inv({ category: "SALES", voucherCode: 6, buyerType: "CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO", operationCode: "N", exemptAmount: D(30), vatLines: [line(3, "100", "0")], ...over });
    const rows = (name: string, invoices: ExportInvoice[]) => Buffer.from(byName(writeIvaSimpleFiles(invoices).files, name)).toString("latin1").split("\r\n").slice(1);
    it("va con su tipo de sujeto y alícuota 3, separado de lo exento; en notas también", () => {
        expect(rows(IVA_SIMPLE_FILE_NAMES.DEBIT, [zero(), zero({ exemptAmount: D(0), vatLines: [line(3, "50", "0"), line(5, "10", "2.10")] })])).toEqual(["620100;1;3;3;150,00;0;;", "620100;1;3;5;10,00;2,10;;", "620100;3;;;;;;30,00"]);
        expect(rows(IVA_SIMPLE_FILE_NAMES.DEBIT_RESTITUTION, [zero({ voucherCode: 8 })])).toEqual(["620100;1;3;3;100,00;0;", "620100;2;;;;;30,00"]);
    });
    it("sin neto al 0 % no agrega renglón; con neto pide la clasificación", () => {
        expect(rows(IVA_SIMPLE_FILE_NAMES.DEBIT, [zero({ vatLines: [line(3, "0", "0")], saleOperationType: null })])).toEqual(["620100;3;;;;;;30,00"]);
        expect(invoiceIssues(zero({ saleOperationType: null }), SETTINGS).map((i) => i.code)).toContain("SALE_OPERATION_TYPE_MISSING");
    });
});

describe("compras por $0,00", () => {
    const zero = () => inv({ category: "PURCHASES", voucherCode: 1, purchaseCreditConcept: null });
    const full = () => inv({ category: "PURCHASES", voucherCode: 1, vatLines: [line(5, "100", "21", "DIRECT_COMPUTABLE", "21")] });
    it("no bloquean ni van en el archivo, y se informan", () => {
        expect(invoiceIssues(zero(), SETTINGS).filter((i) => i.level === "EXPORT")).toEqual([]);
        const { files, omitted } = writeLidFiles([zero(), full(), zero()], SETTINGS);
        expect(files.map((f) => [f.name, f.records])).toEqual([[LID_FILE_NAMES.PURCHASES_GENERAL_VOUCHERS, 1], [LID_FILE_NAMES.PURCHASES_GENERAL_ALIQUOTS, 1]]);
        expect(omitted.find((o) => o.name.startsWith("Compras por"))?.reason).toMatch(/^2 sin alícuotas/);
    });
    it("una exenta sin alícuotas sigue pidiendo el código de operación", () => {
        expect(invoiceIssues(inv({ category: "PURCHASES", voucherCode: 1, exemptAmount: D(50) }), SETTINGS).map((i) => i.code)).toContain("OPERATION_CODE_MISSING");
    });
    it("el robot las cuenta: ARCA las conserva", async () => {
        const { filingPlan } = await import("@/lib/arca-sync/filing-plan");
        const name = LID_FILE_NAMES.PURCHASES_GENERAL_VOUCHERS;
        const plan = filingPlan({ files: [{ name, data: Buffer.from("x") }], info: [{ name, records: 138 }], emptyPurchases: 2, creditProrationMode: "NONE", adjustments: [], creditArt91Applied: 0, proration: null });
        expect(plan.purchases?.records).toBe(140);
    });
});

function sampleInvoices(): ExportInvoice[] {
    seq = 0;
    return [
        // Ventas
        inv({ category: "SALES", voucherCode: 1, counterpartyVatConditionCode: 1, vatLines: [line(5, "1000.00", "210.00"), line(4, "200.00", "21.00")] }),
        inv({ category: "SALES", voucherCode: 6, counterpartyDocType: 99, counterpartyDocNumber: "0", counterpartyName: "CONSUMIDOR FINAL", counterpartyVatConditionCode: 5, vatLines: [line(5, "500.00", "105.00")] }),
        inv({ category: "SALES", voucherCode: 6, counterpartyDocType: 96, counterpartyDocNumber: "30111222", counterpartyName: "Ñandú García", counterpartyVatConditionCode: 6, vatLines: [line(5, "100.00", "21.00")], dationInPayment: true }),
        inv({ category: "SALES", voucherCode: 3, counterpartyVatConditionCode: 1, vatLines: [line(5, "100.00", "21.00")] }), // NC emitida
        inv({ category: "SALES", voucherCode: 1, counterpartyVatConditionCode: 1, exemptAmount: D("300.00"), operationCode: "E", saleOperationType: null, vatLines: [] }), // sólo exenta
        inv({ category: "SALES", voucherCode: 19, counterpartyDocType: 80, counterpartyDocNumber: "50000000016", counterpartyName: "CLIENTE EXTERIOR", operationCode: "X", activityCode: null, saleOperationType: null, vatLines: [line(3, "800.00", "0.00")] }),
        // Compras
        inv({ category: "PURCHASES", voucherCode: 1, vatLines: [line(5, "400.00", "84.00", "DIRECT_COMPUTABLE", "84.00")], vatPerceptionAmount: D("12.00") }),
        inv({ category: "PURCHASES", voucherCode: 1, counterpartyDocNumber: CUIT_B, purchaseCreditConcept: "SERVICES", vatLines: [line(4, "100.00", "10.50", "DIRECT_COMPUTABLE", "10.50"), line(5, "50.00", "10.50", "DIRECT_COMPUTABLE", "10.50")] }),
        inv({ category: "PURCHASES", voucherCode: 3, vatLines: [line(5, "40.00", "8.40", "DIRECT_COMPUTABLE", "8.40")] }), // NC recibida
        inv({ category: "PURCHASES", voucherCode: 11, purchaseCreditConcept: null, netWithoutVatBreakdownAmount: D("77.00"), vatLines: [] }), // factura C
    ];
}

function toCalc(i: ExportInvoice): InvoiceForCalc {
    return {
        category: i.category, netAmount: D(0), vatAmount: D(0), totalAmount: D(0),
        voucherCode: i.voucherCode, taxedNetAmount: i.taxedNetAmount, totalVatAmount: i.totalVatAmount,
        netWithoutVatBreakdownAmount: i.netWithoutVatBreakdownAmount, directComputableVatCreditAmount: i.directComputableVatCreditAmount,
        grossIncomeTaxBaseAmount: i.category === "SALES" ? D(0) : null, voucherTotalAmount: i.voucherTotalAmount,
        vatLines: i.vatLines.map((l) => ({ vatAmount: l.vatAmount, creditAllocation: l.creditAllocation })),
    } as InvoiceForCalc;
}

const byName = (files: { name: string; bytes: Uint8Array }[], name: string) => {
    const f = files.find((x) => x.name === name);
    if (!f) throw new Error(`falta ${name}`);
    return f.bytes;
};

describe("Libro IVA Digital: escritura verificada con el lector del importador (independiente)", () => {
    const invoices = sampleInvoices();
    const { files, omitted } = writeLidFiles(invoices, SETTINGS);

    it("genera los pares general de ventas y compras; omite TurIVA y no genera vacíos", () => {
        expect(files.map((f) => f.name).sort()).toEqual([
            LID_FILE_NAMES.PURCHASES_GENERAL_ALIQUOTS, LID_FILE_NAMES.PURCHASES_GENERAL_VOUCHERS,
            LID_FILE_NAMES.SALES_GENERAL_ALIQUOTS, LID_FILE_NAMES.SALES_GENERAL_VOUCHERS,
        ].sort());
        expect(files.every((f) => f.bytes.length > 0)).toBe(true);
        expect(omitted).toEqual([]);
    });

    it("longitudes del diseño (266 / 62 / 325 / 84), ANSI de un byte por carácter y CRLF", () => {
        const check = (name: string, len: number) => {
            const b = byName(files, name);
            const text = Buffer.from(b).toString("latin1");
            const lines = text.split("\r\n");
            expect(lines.at(-1)).toBe("");
            for (const l of lines.slice(0, -1)) expect(l.length).toBe(len);
        };
        check(LID_FILE_NAMES.SALES_GENERAL_VOUCHERS, 266);
        check(LID_FILE_NAMES.SALES_GENERAL_ALIQUOTS, 62);
        check(LID_FILE_NAMES.PURCHASES_GENERAL_VOUCHERS, 325);
        check(LID_FILE_NAMES.PURCHASES_GENERAL_ALIQUOTS, 84);
        // "Ñandú García" en ISO 8859-1: Ñ = 0xD1, ú = 0xFA, í = 0xED.
        const sales = byName(files, LID_FILE_NAMES.SALES_GENERAL_VOUCHERS);
        expect([...sales].includes(0xd1) && [...sales].includes(0xfa) && [...sales].includes(0xed)).toBe(true);
    });

    it("posiciones fijas del Anexo I (verificadas a mano en el primer registro de ventas)", () => {
        const first = Buffer.from(byName(files, LID_FILE_NAMES.SALES_GENERAL_VOUCHERS)).toString("latin1").split("\r\n")[0];
        const pos = (a: number, b: number) => first.slice(a - 1, b);
        expect(pos(1, 8)).toBe("20270115");
        expect(pos(9, 11)).toBe("001");
        expect(pos(12, 16)).toBe("00003");
        expect(pos(17, 36)).toBe("00000000000000000001");
        expect(pos(37, 56)).toBe("00000000000000000001");
        expect(pos(57, 58)).toBe("80");
        expect(pos(59, 78)).toBe(CUIT_A.padStart(20, "0"));
        expect(pos(79, 108)).toBe("PROVEEDOR SINTETICO SA        ");
        expect(pos(109, 123)).toBe("000000000143100"); // 1000 + 210 + 200 + 21
        expect(pos(229, 231)).toBe("PES");
        expect(pos(232, 241)).toBe("0001000000");
        expect(pos(242, 242)).toBe("2");
        expect(pos(243, 243)).toBe("0");
        expect(pos(259, 266)).toBe("00000000");
    });

    it("el importador vuelve a leer todo como importable y con los mismos importes (ida y vuelta)", () => {
        for (const category of ["SALES", "PURCHASES"] as const) {
            const vName = category === "SALES" ? LID_FILE_NAMES.SALES_GENERAL_VOUCHERS : LID_FILE_NAMES.PURCHASES_GENERAL_VOUCHERS;
            const aName = category === "SALES" ? LID_FILE_NAMES.SALES_GENERAL_ALIQUOTS : LID_FILE_NAMES.PURCHASES_GENERAL_ALIQUOTS;
            const vouchers = parseLidFile(byName(files, vName), category, "VOUCHERS");
            const aliquots = parseLidFile(byName(files, aName), category, "ALIQUOTS");
            expect(vouchers.issues).toEqual([]);
            expect(aliquots.issues).toEqual([]);
            const preview = buildImportPreview(
                { category, period: { month: 1, year: 2027 }, settings: { creditProrationMode: "NONE", globalCoefficient: null, turivaIncluded: false }, existingKeys: new Set() },
                vouchers, aliquots,
            );
            expect(preview.fileErrors).toEqual([]);
            const mine = invoices.filter((i) => i.category === category);
            expect(preview.rows.map((r) => [r.status, r.messages])).toEqual(mine.map(() => ["OK", []]));
            for (const r of preview.rows) {
                const orig = mine.find((i) => i.voucherCode === r.model!.voucherCode && i.number === r.model!.number)!;
                expect(r.model!.voucherTotalAmount.toFixed(2)).toBe(orig.voucherTotalAmount!.toFixed(2));
                expect(r.model!.totalVatAmount.toFixed(2)).toBe(orig.totalVatAmount!.toFixed(2));
                expect(r.model!.taxedNetAmount.toFixed(2)).toBe(orig.taxedNetAmount!.toFixed(2));
                expect(r.model!.exemptAmount.toFixed(2)).toBe(orig.exemptAmount!.toFixed(2));
                expect(r.model!.vatPerceptionAmount.toFixed(2)).toBe(orig.vatPerceptionAmount!.toFixed(2));
                expect(r.model!.counterpartyName).toBe(orig.counterpartyName);
                expect(r.model!.operationCode).toBe(orig.vatLines.some((l) => l.vatRateCode === 3) || orig.vatLines.length === 0 ? (orig.operationCode ?? null) : null);
            }
            // Notas de crédito: importes positivos en el archivo; el signo lo da el código (sin doble inversión).
            const signed = preview.reconciliation.importable.CONSOLIDATED.vat;
            const expected = mine.reduce((s, i) => s.plus(i.totalVatAmount!.times([3, 8, 13, 21, 53].includes(i.voucherCode!) ? -1 : 1)), D(0));
            expect(signed.toFixed(2)).toBe(expected.toFixed(2));
        }
    });

    it("compras B/C con cantidad de alícuotas 0 y sin registro de alícuotas; venta sólo exenta con 0003 neto 0 y código E", () => {
        const pv = Buffer.from(byName(files, LID_FILE_NAMES.PURCHASES_GENERAL_VOUCHERS)).toString("latin1").split("\r\n");
        const factC = pv.find((l) => l.slice(8, 11) === "011")!;
        expect(factC.slice(237, 238)).toBe("0");
        const pa = Buffer.from(byName(files, LID_FILE_NAMES.PURCHASES_GENERAL_ALIQUOTS)).toString("latin1");
        expect(pa.split("\r\n").some((l) => l.startsWith("011"))).toBe(false);
        const sa = Buffer.from(byName(files, LID_FILE_NAMES.SALES_GENERAL_ALIQUOTS)).toString("latin1").split("\r\n");
        const sv = Buffer.from(byName(files, LID_FILE_NAMES.SALES_GENERAL_VOUCHERS)).toString("latin1").split("\r\n");
        const exemptIdx = sv.findIndex((l) => l.slice(242, 243) === "E");
        expect(exemptIdx).toBeGreaterThanOrEqual(0);
        const num = sv[exemptIdx].slice(16, 36);
        const al = sa.filter((l) => l.slice(8, 28) === num);
        expect(al).toHaveLength(1);
        expect(al[0].slice(28, 43)).toBe("0".repeat(15));
        expect(al[0].slice(43, 47)).toBe("0003");
    });

    it("mismo orden de comprobantes en cabecera y alícuotas", () => {
        const sv = Buffer.from(byName(files, LID_FILE_NAMES.SALES_GENERAL_VOUCHERS)).toString("latin1").split("\r\n").filter(Boolean);
        const sa = Buffer.from(byName(files, LID_FILE_NAMES.SALES_GENERAL_ALIQUOTS)).toString("latin1").split("\r\n").filter(Boolean);
        const order = sv.flatMap((l) => Array(Number(l.slice(241, 242))).fill(l.slice(8, 36)));
        expect(sa.map((l) => l.slice(0, 28))).toEqual(order);
    });

    it("crédito computable del campo 21 según la modalidad del período", () => {
        const one = [inv({ category: "PURCHASES", voucherCode: 1, vatLines: [line(5, "100.00", "21.00", "DIRECT_COMPUTABLE", "10.00")] })];
        one[0].directComputableVatCreditAmount = D("10.00");
        const f21 = (mode: string) => Buffer.from(writeLidFiles(one, { creditProrationMode: mode, turivaIncluded: false }).files[0].bytes).toString("latin1").slice(239, 254);
        expect(f21("NONE")).toBe("000000000002100");
        expect(f21("DIRECT")).toBe("000000000001000");
        expect(f21("DIRECT_AND_GLOBAL")).toBe("000000000001000");
        expect(f21("GLOBAL")).toBe("000000000000000");
    });

    it("TurIVA en archivo propio con el reintegro (281 posiciones)", () => {
        const t = [inv({ category: "SALES", voucherCode: 195, lidSection: "TURIVA", turivaRefundAmount: D("15.00"), vatLines: [line(5, "100.00", "21.00")] })];
        const out = writeLidFiles(t, { creditProrationMode: "NONE", turivaIncluded: true });
        const v = Buffer.from(out.files.find((f) => f.name === LID_FILE_NAMES.SALES_TURIVA_VOUCHERS)!.bytes).toString("latin1").split("\r\n")[0];
        expect(v).toHaveLength(281);
        expect(v.slice(266, 281)).toBe("000000000001500");
        // Rechazo real de ARCA (21/12/2026): total = suma de importes − reintegro; código de operación «T».
        expect(v.slice(108, 123)).toBe("000000000010600");
        expect(v.slice(242, 243)).toBe("T");
        const pass = (doc: string) => invoiceIssues(inv({ category: "SALES", voucherCode: 195, counterpartyDocType: 94, counterpartyDocNumber: doc, vatLines: [line(5, "100.00", "21.00")] }), SETTINGS).map((i) => i.code);
        expect(pass("0")).toContain("PASSPORT_MISSING");
        expect(pass("000")).toContain("PASSPORT_MISSING");
        expect(pass("AB123")).not.toContain("PASSPORT_MISSING");
        expect(pass("12345678")).not.toContain("PASSPORT_MISSING");
        expect(out.omitted.map((o) => o.name)).toContain(LID_FILE_NAMES.SALES_GENERAL_VOUCHERS);
    });

    it("formato: importes negativos con '-' en la primera posición; texto fuera de ANSI se rechaza", () => {
        expect(lidAmount(D("-12.34"))).toBe("-00000000001234");
        expect(lidAmount(D("0"))).toBe("000000000000000");
        expect(() => lidAmount(D("10000000000000.00"))).toThrow(ExportFormatError);
        expect(lidText("Comillas “tipográficas” – guion", 40)).toBe('Comillas "tipográficas" - guion         ');
        expect(() => lidText("Emoji 😀", 30)).toThrow(ExportFormatError);
    });
});

/** Parser CSV de la prueba (independiente del escritor). */
function parseCsv(b: Uint8Array): string[][] {
    const text = Buffer.from(b).toString("latin1");
    expect(text.endsWith("\r\n")).toBe(false);
    return text.split("\r\n").map((l) => l.split(";"));
}

describe("IVA Simple: apertura de otros conceptos", () => {
    const invoices = sampleInvoices();
    const { files, totals } = writeIvaSimpleFiles(invoices);

    it("encabezados como las plantillas de IVA Simple y cantidad completa de campos en cada registro", () => {
        const df = parseCsv(byName(files, IVA_SIMPLE_FILE_NAMES.DEBIT));
        expect(df[0].join(";")).toBe('"Actividad";"Tipo de Operacion";"Tipo de sujeto comprador";"Codigo de Alicuota";"Monto Neto Gravado";"Debito Fiscal Facturado";"Debito Fiscal O.D.P.";"Monto Neto Exento o No Gravado"');
        expect(df.every((r) => r.length === 8)).toBe(true);
        const rdf = parseCsv(byName(files, IVA_SIMPLE_FILE_NAMES.DEBIT_RESTITUTION));
        expect(rdf[0].join(";")).toBe('"Actividad";"Tipo de Operacion";"Tipo de sujeto comprador";"Codigo de Alicuota";"Monto Neto Gravado";"Debito Fiscal a Restituir";"Monto Neto Exento o No Gravado"');
        expect(rdf.every((r) => r.length === 7)).toBe(true);
        const cf = parseCsv(byName(files, IVA_SIMPLE_FILE_NAMES.CREDIT));
        expect(cf[0].join(";")).toBe('"Concepto";"Codigo de Alicuota";"Monto Neto Gravado";"Credito Fiscal Facturado";"Credito Fiscal Computable"');
        expect(cf.every((r) => r.length === 5)).toBe(true);
        const rcf = parseCsv(byName(files, IVA_SIMPLE_FILE_NAMES.CREDIT_RESTITUTION));
        expect(rcf[0].join(";")).toBe('"Concepto";"Codigo de Alicuota";"Monto Neto Gravado";"Credito Fiscal Facturado"');
        expect(rcf.every((r) => r.length === 4)).toBe(true);
    });

    it("débito: agrupado por actividad, tipo, sujeto y alícuota; O.D.P. sólo para la dación en pago; exentas en tipo 3; sin exportaciones", () => {
        const df = parseCsv(byName(files, IVA_SIMPLE_FILE_NAMES.DEBIT)).slice(1);
        expect(df).toEqual([
            ["620100", "1", "1", "4", "200,00", "21,00", "", ""],
            ["620100", "1", "1", "5", "1000,00", "210,00", "", ""],
            ["620100", "1", "2", "5", "100,00", "21,00", "21,00", ""],
            ["620100", "1", "3", "5", "500,00", "105,00", "", ""],
            ["620100", "3", "", "", "", "", "", "300,00"],
        ]);
        expect(totals.exportsTotal.toFixed(2)).toBe("800.00");
    });

    it("restitución de débito con las notas de crédito emitidas (importes positivos)", () => {
        expect(parseCsv(byName(files, IVA_SIMPLE_FILE_NAMES.DEBIT_RESTITUTION)).slice(1)).toEqual([["620100", "1", "1", "5", "100,00", "21,00", ""]]);
    });

    it("crédito por concepto y alícuota con el computable; restitución con las notas de crédito recibidas; las C no integran", () => {
        expect(parseCsv(byName(files, IVA_SIMPLE_FILE_NAMES.CREDIT)).slice(1)).toEqual([
            ["1", "5", "400,00", "84,00", "84,00"],
            ["3", "4", "100,00", "10,50", "10,50"],
            ["3", "5", "50,00", "10,50", "10,50"],
        ]);
        expect(parseCsv(byName(files, IVA_SIMPLE_FILE_NAMES.CREDIT_RESTITUTION)).slice(1)).toEqual([["1", "5", "40,00", "8,40"]]);
    });

    it("conciliación con el MISMO motor de la pantalla: débito y crédito por compras", () => {
        const liq = computeLiquidation({ invoices: invoices.map(toCalc), taxRecords: [], client: { defaultIibbRate: D(3) } });
        expect(totals.debitVat.minus(totals.debitRestitutionVat).toFixed(2)).toBe(liq.iva.debit.toFixed(2));
        expect(totals.creditComputable.minus(totals.creditRestitutionVat).toFixed(2)).toBe(liq.iva.creditPurchases.toFixed(2));
    });

    it("no inventa datos: sin actividad, tipo o sujeto, no genera el archivo", () => {
        const bad = sampleInvoices();
        bad[0].activityCode = null;
        expect(() => writeIvaSimpleFiles(bad)).toThrow(ExportFormatError);
        const noBuyer = sampleInvoices();
        noBuyer[0].counterpartyVatConditionCode = 7; // no categorizado: no se deriva
        expect(() => writeIvaSimpleFiles(noBuyer)).toThrow(/sujeto/);
        const prorr = sampleInvoices();
        prorr[6].vatLines = [line(5, "400.00", "84.00", "GLOBAL_PRORATION")];
        expect(() => writeIvaSimpleFiles(prorr)).toThrow(/prorrateo/); // sin coeficiente
    });

    it("prorrateo global: coeficiente en cada renglón, total idéntico al motor (centavos al renglón mayor) y NC restituida completa", () => {
        seq = 300;
        const buy = (concept: string, net: string, vat: string, voucherCode = 1) => inv({ category: "PURCHASES", voucherCode, purchaseCreditConcept: concept as never, totalVatAmount: D(vat), vatLines: [line(5, net, vat, "GLOBAL_PRORATION")] });
        const rows = [buy("GOODS", "100.05", "21.01"), buy("LEASES", "100.05", "21.01"), buy("SERVICES", "100.10", "21.02"), buy("GOODS", "10.00", "2.10", 3)];
        const coef = D("0.5");
        const { files, totals } = writeIvaSimpleFiles(rows, coef);
        const credit = parseCsv(byName(files, IVA_SIMPLE_FILE_NAMES.CREDIT)).slice(1);
        // 10,505 → 10,51 dos veces + 10,51 = 31,53; el motor da 63,04 × 0,5 = 31,52: el centavo baja del mayor.
        expect(credit.map((r) => r[4])).toEqual(["10,51", "10,51", "10,50"]);
        expect(totals.creditRestitutionVat.toFixed(2)).toBe("2.10");
        const liq = computeLiquidation({ invoices: rows.map(toCalc), taxRecords: [], client: { defaultIibbRate: D(3) }, vatSettings: { creditProrationMode: "GLOBAL", globalCoefficient: coef, turivaIncluded: false } as never });
        expect(totals.creditComputable.minus(totals.creditRestitutionVat).toFixed(2)).toBe(liq.iva.creditPurchases.toFixed(2));
        // Un solo aviso por período, que no bloquea.
        const issues = periodExportIssues(rows, [], { creditProrationMode: "GLOBAL", turivaIncluded: false, globalCoefficient: coef });
        expect(issues.filter((i) => i.code === "GLOBAL_PRORATION_APERTURA").map((i) => i.level)).toEqual(["WARNING"]);
        expect(issues.filter((i) => i.level === "EXPORT")).toEqual([]);
    });

    it("importes con coma decimal, sin separador de miles y hasta 13 enteros", () => {
        expect(csvAmount(D("1234567.5"), 13)).toBe("1234567,50");
        expect(() => csvAmount(D("12345678901234"), 13)).toThrow(ExportFormatError);
        expect(() => csvAmount(D("-1"), 13)).toThrow(ExportFormatError);
    });
});

describe("Clasificación: derivación literal y controles", () => {
    it("tipo de sujeto derivado sólo de condiciones con correspondencia literal", () => {
        expect(buyerTypeFromVatCondition(1)).toBe("RESPONSABLE_INSCRIPTO");
        expect(buyerTypeFromVatCondition(6)).toBe("MONOTRIBUTO");
        expect(buyerTypeFromVatCondition(5)).toBe("CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO");
        for (const c of [7, 8, 9, 10, null]) expect(buyerTypeFromVatCondition(c)).toBeNull();
    });

    it("bloqueos de exportación: actividad, tipo, sujeto, concepto y código de operación faltantes", () => {
        seq = 100;
        const s = inv({ category: "SALES", voucherCode: 1, activityCode: null, saleOperationType: null, vatLines: [line(5, "10.00", "2.10")] });
        expect(invoiceIssues(s, SETTINGS).map((i) => [i.level, i.code])).toEqual([
            ["EXPORT", "SALE_ACTIVITY_MISSING"], ["EXPORT", "SALE_OPERATION_TYPE_MISSING"], ["EXPORT", "SALE_BUYER_TYPE_MISSING"],
        ]);
        const p = inv({ category: "PURCHASES", voucherCode: 1, purchaseCreditConcept: null, vatLines: [line(3, "10.00", "0.00", "DIRECT_COMPUTABLE", "0.00")] });
        expect(invoiceIssues(p, SETTINGS).map((i) => i.code)).toEqual(["OPERATION_CODE_MISSING", "PURCHASE_CONCEPT_MISSING"]);
    });

    it("percepción del comprobante sin registrar: advertencia (no se computa ni se duplica)", () => {
        const invoices = sampleInvoices();
        const issues = periodExportIssues(invoices, [], SETTINGS);
        expect(issues.filter((i) => i.code === "INVOICE_PERCEPTIONS_NOT_REGISTERED")).toHaveLength(1);
        const linked: ExportTaxRecord = { id: "t1", date: "2027-01-15", type: "PERCEPCION IVA", amount: D("12.00"), nature: "PERCEPTION", taxCode: null, regimeCode: 493, agentCuit: CUIT_A, intermediaryCuit: null, voucherTypeCode: 1, voucherNumber: "00003-00000007", certificateNumber: null, customsDocument: null, invoiceId: invoices[6].id };
        expect(periodExportIssues(invoices, [linked], SETTINGS).filter((i) => i.code === "INVOICE_PERCEPTIONS_NOT_REGISTERED")).toHaveLength(0);
        // Excluida a mano: ya se decidió. Nota de crédito registrada en negativo: coincide y avisa del formato.
        const codes = (x: ReturnType<typeof periodExportIssues>) => x.map((i) => i.code).filter((c) => /PERCEPTION/.test(c));
        expect(codes(periodExportIssues(invoices, [], SETTINGS, new Set([invoices[6].id])))).toEqual([]);
        expect(codes(periodExportIssues([{ ...invoices[6], voucherCode: 3 }], [{ ...linked, amount: D("-12.00"), voucherTypeCode: 3 }], SETTINGS))).toEqual(["CREDIT_NOTE_PERCEPTION"]);
        // ARCA la informó sumada a la de otro comprobante del agente: aclaración, sin advertencia.
        const twin = { ...invoices[6], id: "twin", vatPerceptionAmount: D("5.00") };
        const sum = { ...linked, amount: D("17.00"), invoiceId: null, agentCuit: invoices[6].counterpartyDocNumber };
        expect(periodExportIssues([...invoices, twin], [sum], SETTINGS).filter((i) => i.code.startsWith("INVOICE_PERCEPTIONS_")).map((i) => [i.level, i.code]))
            .toEqual([["INFO", "INVOICE_PERCEPTIONS_GROUPED"], ["INFO", "INVOICE_PERCEPTIONS_GROUPED"]]);
    });
});

describe("F.2051: retenciones, percepciones y percepciones aduaneras", () => {
    const base = { taxCode: null, regimeCode: null, agentCuit: null, intermediaryCuit: null, voucherTypeCode: null, voucherNumber: null, certificateNumber: null, customsDocument: null, invoiceId: null };
    const records: ExportTaxRecord[] = [
        { ...base, id: "r1", date: "2027-01-10", type: "RETENCION IVA", amount: D("1500.5"), nature: "RETENTION", taxCode: 767, regimeCode: 830, agentCuit: CUIT_AGENT, voucherTypeCode: 6, voucherNumber: "000012345678", certificateNumber: "0001-00001234" },
        { ...base, id: "p1", date: "2027-01-12", type: "PERCEPCION IVA", amount: D("200"), nature: "PERCEPTION", regimeCode: 493, agentCuit: CUIT_AGENT, voucherTypeCode: 1, voucherNumber: "00003-00000007" },
        { ...base, id: "c1", date: "2027-01-20", type: "PERCEPCION IVA", amount: D("-50"), nature: "CUSTOMS_PERCEPTION", regimeCode: 1, customsDocument: "27-001-IC04-123456-K" },
        { ...base, id: "i1", date: "2027-01-20", type: "RETENCION IIBB", amount: D("99"), nature: null },
    ];
    it("columnas y formatos del diseño, sin encabezado; IIBB fuera", () => {
        const { files, totals } = writeF2051Files(records);
        expect(Buffer.from(byName(files, F2051_FILE_NAMES.RETENTIONS)).toString("latin1")).toBe(`767;830;${CUIT_AGENT};;2027-01-10;6;000012345678;0001-00001234;1500,50`);
        expect(Buffer.from(byName(files, F2051_FILE_NAMES.PERCEPTIONS)).toString("latin1")).toBe(`493;${CUIT_AGENT};;2027-01-12;1;00003-00000007;200,00`);
        expect(Buffer.from(byName(files, F2051_FILE_NAMES.CUSTOMS)).toString("latin1")).toBe("1;2027-01-20;27-001-IC04-123456-K;-50,00");
        expect(totals.retentions.plus(totals.perceptions).plus(totals.customs).toFixed(2)).toBe("1650.50");
    });
    it("datos faltantes o inválidos: no genera", () => {
        expect(() => writeF2051Files([{ ...records[0], certificateNumber: null }])).toThrow(ExportFormatError);
        expect(() => writeF2051Files([{ ...records[2], customsDocument: "27-001-IC04-123456-O" }])).toThrow(/despacho/);
        expect(() => writeF2051Files([{ ...records[1], amount: D("0") }])).toThrow(ExportFormatError);
        // Negativa sólo en la percepción de una nota de crédito (tipo 3).
        expect(() => writeF2051Files([{ ...records[1], amount: D("-10") }])).toThrow(ExportFormatError);
    });
    it("percepción de una nota de crédito (tipo 3): negativa, como en el CSV de ARCA; resta del total", () => {
        const nc = { ...records[1], id: "p2", amount: D("-50"), voucherTypeCode: 3, voucherNumber: "0000006100013480" };
        const { files, totals } = writeF2051Files([records[1], nc]);
        expect(Buffer.from(byName(files, F2051_FILE_NAMES.PERCEPTIONS)).toString("latin1")).toBe(
            `493;${CUIT_AGENT};;2027-01-12;1;00003-00000007;200,00\r\n493;${CUIT_AGENT};;2027-01-12;3;00061-00013480;-50,00`,
        );
        expect(totals.perceptions.toFixed(2)).toBe("150.00");
    });
    it("número de factura con otro largo de punto de venta: usa la factura vinculada, sólo si son los mismos dígitos", () => {
        const odd = { ...records[1], voucherNumber: "0045670000000089", invoiceId: "f1" };
        const number = (record: ExportTaxRecord, invoices?: { id: string; pointOfSale: number; number: number }[]) =>
            Buffer.from(byName(writeF2051Files([record], invoices).files, F2051_FILE_NAMES.PERCEPTIONS)).toString("latin1").split(";")[5];
        expect(number(odd, [{ id: "f1", pointOfSale: 4567, number: 89 }])).toBe("04567-00000089");
        expect(number(odd, [{ id: "f1", pointOfSale: 4568, number: 89 }])).toBe("0045670000000089");
        expect(number({ ...odd, invoiceId: null }, [{ id: "f1", pointOfSale: 4567, number: 89 }])).toBe("0045670000000089");
    });
    it("número de factura sin guion: va como 99999-99999999 (ARCA descarta la fila si no)", async () => {
        const { f2051VoucherNumber } = await import("@/lib/vat-export/f2051-csv");
        expect(f2051VoucherNumber(1, "529800090475")).toBe("05298-00090475");
        expect(f2051VoucherNumber(1, "0000006200927290")).toBe("00062-00927290");
        expect(f2051VoucherNumber(1, "507484115")).toBe("00005-07484115");
        expect(f2051VoucherNumber(4, "47-81331")).toBe("00047-00081331");
        expect(f2051VoucherNumber(1, "12345678")).toBe("12345678"); // sin punto de venta: queda igual
        expect(f2051VoucherNumber(5, "0000000041524476")).toBe("0000000041524476"); // tipo 5: texto libre
        expect(f2051VoucherNumber(6, "0000512002526242")).toBe("512002526242"); // orden de pago: hasta 14
    });
});

/** Lector ZIP de la prueba (independiente del escritor; CRC con node:zlib). */
function readZip(zip: Uint8Array): Map<string, Uint8Array> {
    const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let eocd = zip.length - 22;
    while (v.getUint32(eocd, true) !== 0x06054b50) eocd--;
    const n = v.getUint16(eocd + 10, true);
    let p = v.getUint32(eocd + 16, true);
    const out = new Map<string, Uint8Array>();
    for (let k = 0; k < n; k++) {
        expect(v.getUint32(p, true)).toBe(0x02014b50);
        const crc = v.getUint32(p + 16, true), cs = v.getUint32(p + 20, true), us = v.getUint32(p + 24, true), nl = v.getUint16(p + 28, true), off = v.getUint32(p + 42, true);
        const name = Buffer.from(zip.subarray(p + 46, p + 46 + nl)).toString("latin1");
        const start = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true);
        const data = new Uint8Array(inflateRawSync(zip.subarray(start, start + cs)));
        expect(data.length).toBe(us);
        expect(nodeCrc32(data)).toBe(crc);
        out.set(name, data);
        p += 46 + nl;
    }
    return out;
}

describe("Paquete de presentación (ZIP)", () => {
    const invoices = sampleInvoices();
    const ready = invoices.map((i) => (i.id === invoices[6].id ? i : i));
    const record: ExportTaxRecord = { id: "p1", date: "2027-01-15", type: "PERCEPCION IVA", amount: D("12.00"), nature: "PERCEPTION", taxCode: null, regimeCode: 493, agentCuit: CUIT_A, intermediaryCuit: null, voucherTypeCode: 1, voucherNumber: "00003-00000007", certificateNumber: null, customsDocument: null, invoiceId: invoices[6].id };
    const liquidation = computeLiquidation({ invoices: ready.map(toCalc), taxRecords: [{ type: "PERCEPCION IVA", amount: D("12.00"), nature: "PERCEPTION" }], client: { defaultIibbRate: D(3) } });
    const input = {
        mode: "FINAL" as const,
        identity: { clientName: "CLIENTE SINTETICO SA", clientCuit: "30-71111111-1", month: 1, year: 2027 },
        version: 2,
        generatedAt: new Date("2027-02-10T15:00:00.000Z"),
        contentHash: "a".repeat(64),
        settings: { ...SETTINGS, previousTechnicalBalanceReference: null, previousFreeBalanceReference: null },
        adjustments: [{ regime: "LEY_27541_ANEXO_I", contributionsAmount: D("1000"), computableAmount: D("73"), reference: "F.931 01/2027" }],
        liquidation,
        invoices: ready,
        taxRecords: [record],
    };

    it("final: archivos ARCA + resumen + conceptos + LEEME; conciliación OK; huellas correctas", () => {
        const pkg = buildPackage(input);
        expect(pkg.fileName).toBe("IVA_30711111111_202701_v2.zip");
        const entries = readZip(pkg.zip);
        expect([...entries.keys()]).toEqual([...pkg.files.map((f) => f.name), "RESUMEN.txt", "CONCEPTOS_A_CARGAR_EN_ARCA.txt", "LEEME.txt"]);
        for (const f of pkg.files) expect(createHash("sha256").update(entries.get(f.name)!).digest("hex")).toBe(f.sha256);
        expect(pkg.reconciliation.every((r) => r.ok)).toBe(true);
        const resumen = Buffer.from(entries.get("RESUMEN.txt")!).toString("utf8");
        expect(resumen).toContain("versión 2");
        expect(resumen).not.toContain("BORRADOR");
        const manual = Buffer.from(entries.get("CONCEPTOS_A_CARGAR_EN_ARCA.txt")!).toString("utf8");
        expect(manual).toContain("Anexo I Ley 27.541: crédito fiscal 1.000,00 · computable 73,00 (ref. F.931 01/2027)");
        expect(manual).toContain("Total de comprobantes de exportación: 800,00");
    });

    it("determinista: el mismo contenido produce los mismos bytes", () => {
        expect(Buffer.from(buildPackage(input).zip).equals(Buffer.from(buildPackage(input).zip))).toBe(true);
    });

    it("final con bloqueos: no se genera; borrador: se genera identificado y lista lo omitido", () => {
        const blocked = { ...input, invoices: input.invoices.map((i, k) => (k === 0 ? { ...i, activityCode: null } : i)) };
        expect(() => buildPackage(blocked)).toThrow(ExportFormatError);
        const draft = buildPackage({ ...blocked, mode: "DRAFT", version: null });
        expect(draft.fileName).toBe("BORRADOR_IVA_30711111111_202701.zip");
        const entries = readZip(draft.zip);
        expect(entries.has("BORRADOR_RESUMEN.txt")).toBe(true);
        expect(Buffer.from(entries.get("BORRADOR_RESUMEN.txt")!).toString("utf8")).toMatch(/^﻿BORRADOR — NO PRESENTAR/);
        expect(draft.omitted.some((o) => o.name === "IVA_SIMPLE_*.csv")).toBe(true);
        expect(entries.has(LID_FILE_NAMES.SALES_GENERAL_VOUCHERS)).toBe(true);
    });

    it("ZIP: nombres seguros y sin repetidos", () => {
        expect(() => writeZip([{ name: "../x.txt", data: new Uint8Array() }], new Date())).toThrow();
        expect(() => writeZip([{ name: "a.txt", data: new Uint8Array() }, { name: "a.txt", data: new Uint8Array() }], new Date())).toThrow();
    });
});

describe("Huella del contenido (versiones cerradas)", () => {
    // Import dinámico: load.ts usa el cliente Prisma sólo en tipos.
    const base = () => {
        const invoices = sampleInvoices();
        return {
            period: { id: "per1", clientId: "c1", month: 1, year: 2027, status: "OPEN", updatedAt: new Date(0) },
            settings: { creditProrationMode: "NONE", turivaIncluded: false, globalCoefficient: null, previousTechnicalBalance: D(0), previousTechnicalBalanceReference: null, previousFreeBalance: D(0), previousFreeBalanceReference: null },
            adjustments: [],
            invoices,
            taxRecords: [] as ExportTaxRecord[],
        };
    };
    it("v1: campos explícitos; un campo nuevo del cargador no la cambia; un cambio real sí; v0 se conserva para versiones viejas", async () => {
        const { contentHash, contentHashFor, contentHashV0, CONTENT_HASH_SCHEME } = await import("@/lib/vat-export/load");
        const d = base();
        const h = contentHash(d);
        expect(CONTENT_HASH_SCHEME).toBe("v1");
        const withExtra = { ...d, invoices: d.invoices.map((i) => ({ ...i, campoFuturo: "x" }) as unknown as ExportInvoice) };
        expect(contentHash(withExtra)).toBe(h);
        const changed = { ...d, invoices: d.invoices.map((i, k) => (k === 0 ? { ...i, activityCode: "620101" } : i)) };
        expect(contentHash(changed)).not.toBe(h);
        const lineChanged = { ...d, invoices: d.invoices.map((i, k) => (k === 0 ? { ...i, vatLines: [{ ...i.vatLines[0], vatAmount: D("210.01") }, ...i.vatLines.slice(1)] } : i)) };
        expect(contentHash(lineChanged)).not.toBe(h);
        expect(contentHashFor("v1", d)).toBe(h);
        expect(contentHashFor(undefined, d)).toBe(contentHashV0(d));
        expect(contentHashFor("v9", d)).toBeNull();
        // Renglones clasificados: sin ellos la huella no cambia; con ellos, cambiar la actividad de uno sí.
        const items = (activityCode: string) => ({ ...d, invoices: d.invoices.map((i, k) => (k === 0 ? { ...i, items: [{ vatRateCode: 5, netAmount: D(1), vatAmount: D(0), exemptAmount: D(0), nonTaxedAmount: D(0), activityCode }] } : i)) });
        expect(contentHash({ ...d, invoices: d.invoices.map((i) => ({ ...i, items: [] })) })).toBe(h);
        expect(new Set([h, contentHash(items("551022")), contentHash(items("492180"))]).size).toBe(3);
    });
});

describe("documento 99: venta individual sin identificar y venta global diaria (exportación)", () => {
    const sale99 = (o: Partial<ExportInvoice>) =>
        inv({
            category: "SALES", voucherCode: 6, voucherDate: "2027-01-15", counterpartyDocType: 99, counterpartyDocNumber: "0", counterpartyName: "CONSUMIDOR FINAL",
            vatLines: [line(5, "1000.00", "210.00")], voucherTotalAmount: D("1210.00"), counterpartyVatConditionCode: 5, ...o,
        });
    const codes = (i: ExportInvoice) => invoiceIssues(i, SETTINGS).filter((x) => x.level === "EXPORT").map((x) => x.code);

    it("combinaciones válidas: individual B y global diaria de facturas B/C -> sin bloqueos del 99", () => {
        expect(codes(sale99({}))).not.toContain("UNIDENTIFIED_BUYER");
        expect(codes(sale99({ number: 100, numberTo: 180, counterpartyName: "VENTA GLOBAL DIARIA" }))).not.toContain("UNIDENTIFIED_BUYER");
        expect(codes(sale99({ number: 100, numberTo: 180, counterpartyName: "VENTA GLOBAL DIARIA" }))).not.toContain("NUMBER_RANGE");
    });

    it.each([
        ["compra con 99", { category: "PURCHASES" as const, vatLines: [line(5, "1000.00", "210.00", "DIRECT_COMPUTABLE", "210.00")] }],
        ["clase A con 99", { voucherCode: 1 }],
        ["antes del 29/05/2025", { voucherDate: "2025-05-28" }],
        ["número de documento distinto de 0", { counterpartyDocNumber: "12345678" }],
        ["individual desde $ 10.000.000", { voucherTotalAmount: D("10000000.00") }],
        ["global con nota de crédito", { voucherCode: 8, number: 100, numberTo: 180, counterpartyName: "VENTA GLOBAL DIARIA" }],
        ["global sin la leyenda", { number: 100, numberTo: 180, counterpartyName: "CONSUMIDOR FINAL" }],
    ])("%s -> bloquea la exportación (UNIDENTIFIED_BUYER)", (_l, o) => {
        expect(codes(sale99(o))).toContain("UNIDENTIFIED_BUYER");
    });

    it("rango sin documento 99 -> NUMBER_RANGE (no se agrupan ventas identificadas)", () => {
        expect(codes(inv({ category: "SALES", voucherCode: 6, number: 10, numberTo: 20, counterpartyDocType: 96, counterpartyDocNumber: "12345678", vatLines: [line(5, "1.00", "0.21")], voucherTotalAmount: D("1.21") }))).toContain("NUMBER_RANGE");
    });

    it("TXT de ventas: código 99, número 0 y el rango «desde/hasta», leídos con el lector del importador", () => {
        const g = sale99({ pointOfSale: 4, number: 100, numberTo: 180, counterpartyName: "VENTA GLOBAL DIARIA" });
        const { files } = writeLidFiles([g], SETTINGS);
        const parsed = parseLidFile(byName(files, LID_FILE_NAMES.SALES_GENERAL_VOUCHERS), "SALES", "VOUCHERS");
        expect(parsed.issues).toEqual([]);
        const v = parsed.records[0].values;
        expect([Number(v.number), Number(v.numberTo), Number(v.docType), Number(v.docNumber), String(v.name).trim()]).toEqual([100, 180, 99, 0, "VENTA GLOBAL DIARIA"]);
    });
});

describe("tipo de sujeto según la letra", () => {
    it("Factura A clasificada como consumidor final bloquea la exportación; con condición registrada se informa esa", async () => {
        const { buyerTypeForLetter, effectiveBuyerType } = await import("@/lib/vat-export/classification");
        expect(effectiveBuyerType({ voucherCode: 1, buyerType: "CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO", counterpartyVatConditionCode: null })).toBeNull();
        expect(effectiveBuyerType({ voucherCode: 1, buyerType: "CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO", counterpartyVatConditionCode: 6 })).toBe("MONOTRIBUTO");
        expect(effectiveBuyerType({ voucherCode: 6, buyerType: "RESPONSABLE_INSCRIPTO", counterpartyVatConditionCode: null })).toBe("RESPONSABLE_INSCRIPTO");
        expect(buyerTypeForLetter(19, null, null)).toBeUndefined();
        const s = inv({ category: "SALES", voucherCode: 1, buyerType: "CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO", vatLines: [line(5, "255000.00", "53550.00")] });
        expect(invoiceIssues(s, SETTINGS).filter((i) => i.level === "EXPORT").map((i) => i.code)).toEqual(["SALE_BUYER_TYPE_LETTER"]);
    });
});

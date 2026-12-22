import { describe, it, expect } from "vitest";
import { groupRows, looksLikePdf, pdfRows, type PdfRow } from "@/lib/bank-statements/pdf-rows";
import { detectFormat, parseMoney, parseStatement, UnknownStatementFormatError } from "@/lib/bank-statements/parse";

// Extractos SINTÉTICOS (nombres, CUIT y montos inventados): reproducen la
// disposición de columnas de cada banco, nunca datos reales.

type Cell = [number, string];
function page(n: number, lines: [number, Cell[]][]): PdfRow[] {
    return groupRows(n, lines.flatMap(([y, cells]) => cells.map(([x, text]) => ({ x, y, text }))));
}
const fx = (v: { toFixed: (n: number) => string }) => v.toFixed(2);

describe("parseMoney", () => {
    it.each([
        ["1.234,56", "1234.56"],
        ["-1.234,56", "-1234.56"],
        ["$ -150.000,00", "-150000.00"],
        ["-$ 22.330,65", "-22330.65"],
        ["4.597.508,24-", "-4597508.24"],
        ["$ 0,00", "0.00"],
        ["192,00", "192.00"],
    ])("%s → %s", (text, want) => expect(fx(parseMoney(text)!)).toBe(want));

    it.each(["14478", "01/10/26", "25413", "S/CRED", "10/36", "$"])("%s no es importe", (t) => expect(parseMoney(t)).toBeNull());
});

const BNA: PdfRow[] = [
    ...page(1, [
        [800, [[60, "BANCO DE LA"]]],
        [790, [[60, "NACION ARGENTINA"]]],
        [760, [[60, "RESUMEN DE CUENTA"]]],
        [750, [[60, "RESUMEN DE EMISION MENSUAL  PERIODO: 30/09/2026 AL 30/10/2026"]]],
        [740, [[60, "EMPRESA SINTETICA SA  CUIT:  30711111118  RESPONSABLE  INSCRIPTO"]]],
        [437, [[74.7, "FECHA"], [137.1, "MOVIMIENTOS"], [242.7, "COMPROB."], [324.3, "DEBITOS"], [415.5, "CREDITOS"], [525.9, "SALDO"]]],
        [420, [[122.7, "SALDO"], [151.9, "ANTERIOR"], [525.9, "1.000,00"]]],
        [411, [[65.1, "01/10/26 TRANSF.INT.DIST-BANELAR"], [252.3, "14478"], [425.1, "500,00"], [521.1, "1.500,00"]]],
        [403, [[65.1, "01/10/26 GRAVAMEN LEY"], [172, "25413"], [201.2, "S/CRED"], [252.3, "14478"], [343.5, "3,00"], [521.1, "1.497,00"]]],
        [395, [[65.1, "02/10/26 PAGO VEP AFIP"], [252.3, "14480"], [343.5, "2.000,00"], [521.1, "503,00-"]]],
        [387, [[100, "PERIODO 10/2026"]]],
        [120, [[65.1, "SIGUIENTE --->  DOMICILIO SINTETICO 123"]]],
        [100, [[16.8, "____"], [400, "TRANSPORTE"], [521.1, "503,00-"]]],
    ]),
    ...page(2, [
        [437, [[74.7, "FECHA"], [137.1, "MOVIMIENTOS"], [242.7, "COMPROB."], [324.3, "DEBITOS"], [415.5, "CREDITOS"], [525.9, "SALDO"]]],
        [411, [[16.8, "____"], [65.1, "03/10/26 DEBIN 20111111112"], [252.3, "14481"], [425.1, "1.003,00"], [521.1, "500,00"]]],
        [395, [[65.1, "SALDO FINAL"], [521.1, "500,00"]]],
    ]),
];

describe("Banco Nación", () => {
    it("detecta el formato y arma la cadena de saldos con importes sin signo", () => {
        expect(detectFormat(BNA)).toBe("BNA");
        const s = parseStatement(BNA);
        expect(s.errors).toEqual([]);
        expect(s.warnings).toEqual([]);
        expect([fx(s.opening), fx(s.closing)]).toEqual(["1000.00", "500.00"]);
        expect([s.dateFrom, s.dateTo, s.holderCuit]).toEqual(["2026-09-30", "2026-10-30", "30711111118"]);
        expect(s.movements.map((m) => [m.date, m.description, m.reference, fx(m.amount)])).toEqual([
            ["2026-10-01", "TRANSF.INT.DIST-BANELAR", "14478", "500.00"],
            ["2026-10-01", "GRAVAMEN LEY 25413 S/CRED", "14478", "-3.00"],
            ["2026-10-02", "PAGO VEP AFIP PERIODO 10/2026", "14480", "-2000.00"],
            ["2026-10-03", "DEBIN 20111111112", "14481", "1003.00"],
        ]);
        expect([fx(s.inflows), fx(s.outflows)]).toEqual(["1503.00", "-2003.00"]);
    });

    it("no agrega a la descripción el pie de página ni el transporte", () => {
        const s = parseStatement(BNA);
        expect(s.movements.some((m) => /SIGUIENTE|TRANSPORTE|DOMICILIO/.test(m.description))).toBe(false);
    });

    it("si un saldo no cierra, informa el movimiento y no se puede confirmar", () => {
        const broken = BNA.map((r) => {
            if (!r.text.startsWith("02/10/26")) return r;
            const cells = r.cells.map((c) => (c.text === "503,00-" ? { ...c, text: "600,00-" } : c));
            return { ...r, cells, text: cells.map((c) => c.text).join("  ") };
        });
        const s = parseStatement(broken);
        expect(s.errors.map((e) => e.seq)).toContain(3);
    });
});

const MP: PdfRow[] = page(1, [
    [800, [[40, "RESUMEN DE CUENTA EN PESOS"]]],
    [790, [[40, "Persona Sintetica"]]],
    [780, [[40, "CVU:  0000003100000000000001  CUIT/ CUIL:  20111111112"]]],
    [770, [[40, "Periodo:  Del 1 al 31 de octubre de 2026"]]],
    [760, [[40, "Entradas:  $ 1.100,00"]]],
    [750, [[40, "Saldo inicial:  $ 1.000,00  Saldo final:  $ 1.600,00"]]],
    [740, [[40, "Salidas:  $ -500,00"]]],
    [467, [[178.6, "DETALLE DE MOVIMIENTOS"]]],
    [446, [[197.2, "ID de la"]]],
    [442, [[40.5, "Fecha"], [89, "Descripción"], [312.1, "Valor"], [383.8, "Saldo"]]],
    [438, [[197.2, "operación"]]],
    [413, [[40.5, "01-10-2026"], [89, "Rendimientos"], [197.2, "1000000000001"], [294, "$ 100,00"], [350.6, "$ 1.100,00"]]],
    [386, [[89, "Transferencia recibida Ana"]]],
    [379, [[40.5, "01-10-2026"], [197.2, "1000000000002"], [288.6, "$ 1.000,00"], [353.1, "$ 2.100,00"]]],
    [374, [[89, "Beatriz Ejemplo"]]],
    [351, [[89, "Transferencia enviada Proveedor"]]],
    [344, [[40.5, "02-10-2026"], [197.2, "1000000000003"], [293.1, "$ -500,00"], [353.2, "$ 1.600,00"]]],
    [339, [[89, "Sintetico SRL"]]],
    [60, [[40, "Mercado Libre S.R.L. CUIT 30-00000000-0 domicilio sintético"]]],
    [40, [[300, "1/1"]]],
]);

describe("Mercado Pago", () => {
    it("une la descripción partida antes y después de la fila del importe y controla entradas y salidas", () => {
        expect(detectFormat(MP)).toBe("MERCADOPAGO");
        const s = parseStatement(MP);
        expect(s.errors).toEqual([]);
        expect(s.kind).toBe("WALLET");
        expect([s.accountRef, s.holderCuit, s.dateFrom, s.dateTo]).toEqual(["0000003100000000000001", "20111111112", "2026-10-01", "2026-10-31"]);
        expect(s.movements.map((m) => [m.description, m.reference, fx(m.amount)])).toEqual([
            ["Rendimientos", "1000000000001", "100.00"],
            ["Transferencia recibida Ana Beatriz Ejemplo", "1000000000002", "1000.00"],
            ["Transferencia enviada Proveedor Sintetico SRL", "1000000000003", "-500.00"],
        ]);
    });

    it("detecta cuando las entradas no coinciden con el total del extracto", () => {
        const s = parseStatement(MP.map((r) => (r.text.startsWith("Entradas:") ? { ...r, text: "Entradas:  $ 9.999,00", cells: [{ x: 40, text: "Entradas:" }, { x: 90, text: "$ 9.999,00" }] } : r)));
        expect(s.errors.some((e) => /entradas suman/i.test(e.message))).toBe(true);
    });
});

const GALICIA: PdfRow[] = page(1, [
    [800, [[40, "R  esumen de Caja de Ahorro en Pesos"]]],
    [790, [[40, "CUIT del Responsable Impositivo : 20-11111111-2"]]],
    [780, [[40, "Datos de la cuenta  Período de movimientos  Saldos"]]],
    [770, [[400, "$1.000,00"]]],
    [760, [[40, "N° 1111111-1 082-1"]]],
    [750, [[400, "$5.400,00"]]],
    [740, [[40, "CBU  01/10/2026  31/10/2026"]]],
    [404, [[38.4, "Fecha"], [82.2, "Descripción"], [224.4, "Origen"], [307.8, "Crédito"], [424.5, "Débito"], [541.8, "Saldo"]]],
    [383, [[38.4, "02/10/26"], [82.2, "TRANSFERENCIAS CASH"], [307.8, "5.000,00"], [537, "6.000,00"]]],
    [374, [[82.2, "PROVEEDORES"]]],
    [364, [[82.2, "CLIENTE SINTETICO SA"]]],
    [354, [[82.2, "30711111118"]]],
    [332, [[38.4, "05/10/26"], [82.2, "PERCEP. IVA"], [434.7, "-600,00"], [538.2, "5.400,00"]]],
    [322, [[82.2, "IVA RG 4240"]]],
    [300, [[38.4, "Total"], [307.8, "5.000,00"], [424.5, "-600,00"]]],
]);

describe("Galicia", () => {
    it("toma saldos del encabezado y la descripción con el CUIT de la contraparte", () => {
        expect(detectFormat(GALICIA)).toBe("GALICIA");
        const s = parseStatement(GALICIA);
        expect(s.errors).toEqual([]);
        expect([fx(s.opening), fx(s.closing), s.holderCuit]).toEqual(["1000.00", "5400.00", "20111111112"]);
        expect(s.movements.map((m) => [m.description, fx(m.amount)])).toEqual([
            ["TRANSFERENCIAS CASH PROVEEDORES CLIENTE SINTETICO SA 30711111118", "5000.00"],
            ["PERCEP. IVA IVA RG 4240", "-600.00"],
        ]);
    });
});

const SANTANDER: PdfRow[] = page(1, [
    [800, [[28, "Mi resumen de cuenta"]]],
    [790, [[28, "Desde: 02/10/26"]]],
    [785, [[28, "CUIT: 20-11111111-2"]]],
    [780, [[28, "Hasta: 29/10/26"]]],
    [770, [[28, "CBU: 0720000000000000000001"]]],
    [400, [[28, "Movimientos en pesos"]]],
    [389, [[28, "Fecha"], [70, "Comprobante"], [120, "Movimiento"], [337.2, "Caja de Ahorro en pesos"], [416.8, "Cuenta Corriente en pesos"], [529.5, "Saldo en cuenta"]]],
    [366, [[23, "02/10/26"], [115, "Saldo Inicial"], [383.8, "$ 0,00"], [442.5, "-$ 100,00"], [528.5, "-$ 100,00"]]],
    [346, [[23, "07/10/26"], [115, "Pago interes por saldo en cuenta"], [384.1, "$ 1,72"], [529, "-$ 98,28"]]],
    [335, [[115, "Del 01/09/26 al 30/09/26"]]],
    [316, [[23, "07/10/26"], [65, "37000001"], [115, "Transferencia recibida"], [357.5, "$ 1.000,00"], [532.4, "$ 901,72"]]],
    [300, [[28, "Saldo total"], [520, "$ 901,72"]]],
    [280, [[28, "Movimientos en dólares"]]],
    [270, [[23, "08/10/26"], [115, "Compra dólares"], [384, "U$S 10,00"], [529, "U$S 10,00"]]],
]);

describe("Santander", () => {
    it("lee sólo la sección en pesos, desde el saldo inicial", () => {
        expect(detectFormat(SANTANDER)).toBe("SANTANDER");
        const s = parseStatement(SANTANDER);
        expect(s.errors).toEqual([]);
        expect([fx(s.opening), fx(s.closing), s.accountRef]).toEqual(["-100.00", "901.72", "0720000000000000000001"]);
        expect(s.movements.map((m) => [m.description, m.reference, fx(m.amount)])).toEqual([
            ["Pago interes por saldo en cuenta Del 01/09/26 al 30/09/26", null, "1.72"],
            ["Transferencia recibida", "37000001", "1000.00"],
        ]);
    });
});

// Patagonia: «Movimientos de Cuenta» de la banca electrónica. Del más nuevo al
// más viejo, sin saldo inicial, descripción centrada en dos líneas sobre la
// fila de la fecha y una columna para débitos y otra para créditos.
const PATAGONIA: PdfRow[] = [
    ...page(1, [
        [761, [[50, "Movimientos de Cuenta"]]],
        [731, [[52, "Cuenta:"], [155, "CC$ 999-999000111-000"]]],
        [717, [[52, "Titularidad:"], [155, "EMPRESA SINTETICA SAS"]]],
        [663, [[52, "Fecha"], [110.9, "Descripción"], [243.3, "Referencia"], [406.1, "Débito"], [461.8, "Crédito"], [541.9, "Saldo"]]],
        [642, [[110.9, "TRANSFERENCIA ENTRE"], [243.3, "VAR 30711111118 EMPRESA"]]],
        [638, [[52, "03/11/2026"], [459.2, "1.000,00"], [512.9, "2.400,00"]]],
        [634, [[110.9, "CUENTAS"], [243.3, "SINTETICA SAS"]]],
        [617, [[52, "03/11/2026"], [110.9, "TODOCARD MASTERCARD"], [243.3, "000011112222333"], [456.2, "500,00"], [515.3, "1.400,00"]]],
        [596, [[110.9, "IMP.DB/CR BANCARIOS"]]],
        [592, [[52, "02/11/2026"], [400.5, "100,00"], [515.5, "900,00"]]],
        [588, [[110.9, "P/DEBITOS"]]],
        [40, [[536.7, "Pgina 1"]]],
    ]),
    ...page(2, [
        [766, [[110.9, "TRANSF. A TERCEROS"], [243.3, "PRO 20111111112 PROVEEDOR"]]],
        [762, [[52, "01/11/2026"], [387.4, "1.000,00"], [513.2, "1.000,00"]]],
        [758, [[110.9, "EBANK"], [243.3, "SINTETICO"]]],
        [40, [[536.7, "Pgina 2"]]],
    ]),
];

describe("Patagonia", () => {
    it("invierte el orden, une las dos líneas de la descripción y toma el signo de la columna", () => {
        expect(detectFormat(PATAGONIA)).toBe("PATAGONIA");
        const s = parseStatement(PATAGONIA);
        expect(s.errors).toEqual([]);
        expect([s.institution, s.accountRef, s.dateFrom, s.dateTo]).toEqual(["Banco Patagonia", "999999000111000", "2026-11-01", "2026-11-03"]);
        // Saldo inicial: el que deja el movimiento más viejo (un débito de 1.000).
        expect([fx(s.opening), fx(s.closing), fx(s.inflows), fx(s.outflows)]).toEqual(["2000.00", "2400.00", "1500.00", "-1100.00"]);
        expect(s.movements.map((m) => [m.seq, m.date, m.description, m.reference, fx(m.amount)])).toEqual([
            [1, "2026-11-01", "TRANSF. A TERCEROS EBANK PRO 20111111112 PROVEEDOR SINTETICO", null, "-1000.00"],
            [2, "2026-11-02", "IMP.DB/CR BANCARIOS P/DEBITOS", null, "-100.00"],
            [3, "2026-11-03", "TODOCARD MASTERCARD", "000011112222333", "500.00"],
            [4, "2026-11-03", "TRANSFERENCIA ENTRE CUENTAS VAR 30711111118 EMPRESA SINTETICA SAS", null, "1000.00"],
        ]);
    });

    it("marca el eslabón que no cierra", () => {
        const roto = PATAGONIA.map((r) => r.text.startsWith("02/11/2026") ? { ...r, cells: r.cells.map((c) => c.text === "900,00" ? { ...c, text: "950,00" } : c) } : r)
            .map((r) => ({ ...r, text: r.cells.map((c) => c.text).join("  ") }));
        expect(parseStatement(roto).errors.length).toBeGreaterThan(0);
    });
});

describe("formato desconocido", () => {
    it("lanza un error claro", () => {
        expect(() => parseStatement(page(1, [[700, [[40, "Otro banco cualquiera"]]]]))).toThrow(UnknownStatementFormatError);
    });
});

describe("pdfRows: sólo PDF", () => {
    it("reconoce la cabecera %PDF- y rechaza otros archivos antes de abrirlos", async () => {
        expect(looksLikePdf(new TextEncoder().encode("%PDF-1.7\n%âãÏÓ"))).toBe(true);
        expect(looksLikePdf(new TextEncoder().encode("<html>no</html>"))).toBe(false);
        await expect(pdfRows(new TextEncoder().encode("hola"))).rejects.toThrow();
    });
});

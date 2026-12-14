import { describe, it, expect } from "vitest";
import type { PdfRow } from "@/lib/bank-statements/pdf-rows";
import { detectCardFormat, parseCardDate, parseCardStatement } from "@/lib/card-statements/parse";

/** Resúmenes SINTÉTICOS con la disposición de cada banco (posiciones x de las columnas reales). */
let y = 0;
const row = (page: number, cells: [number, string][]): PdfRow => {
    y += 10;
    const cs = cells.map(([x, text]) => ({ x, text }));
    return { page, y, cells: cs, text: cs.map((c) => c.text).join("  ") };
};
const sum = (p: ReturnType<typeof parseCardStatement>) => p.items.map((i) => [i.date, i.description, i.installment ? `${i.installment.n}/${i.installment.of}` : "", i.ars.toFixed(2), i.usd.toFixed(2), i.kind]);

describe("parseCardDate", () => {
    it("formatos de los cuatro bancos", () => {
        expect(["19/10/26", "18-07-26", "21-Sep-26", "22.10.26", "22 Oct 26", "28-Abr-26", "02-Dic-26"].map(parseCardDate)).toEqual(["2026-10-19", "2026-07-18", "2026-09-21", "2026-10-22", "2026-10-22", "2026-04-28", "2026-12-02"]);
        expect(parseCardDate("32/10/26")).toBeNull();
    });
});

describe("Santander (Visa / American Express)", () => {
    const rows = [
        row(1, [[40, "Resumen Visa"]]),
        row(1, [[40, "TITULAR SINTETICO"], [427, "Cuenta Nº 1111111111"]]),
        row(1, [[439, "CUIT: 30-50000845-4"]]),
        row(1, [[67, "Cierre"], [140, "Vencimiento"], [241, "Cierre"], [313, "Vencimiento"], [407, "Próximo"], [482, "Próximo"]]),
        row(1, [[60, "01/10/26"], [148, "09/10/26"], [234, "29/10/26"], [320, "11/11/26"], [406, "26/11/26"], [481, "04/12/26"]]),
        row(1, [[42, "Total a pagar"]]),
        row(2, [[40, "Pago anterior y devoluciones"]]),
        row(2, [[45, "09/10/26"], [104, "Saldo anterior"], [387, "$ 1.000,00"], [497, "U$S 20,00"]]),
        row(2, [[104, "Su pago en pesos 31.000,00 tc1550,000"], [383, "-$ 1.000,00"], [493, "-U$S 20,00"]]),
        row(2, [[53, "Saldo del resumen anterior"], [428, "$ 0,00"], [509, "U$S 0,00"]]),
        row(2, [[42, "Movimientos de TITULAR SINTETICO"]]),
        row(2, [[45, "11/03/26"], [104, "Comercio cuotas"], [250, "8 de 9"], [300, "008039"], [404, "$ 100,00"]]),
        row(2, [[104, "Otro comercio"], [250, "2 de 12"], [300, "008079"], [404, "$ 50,00"]]),
        row(2, [[45, "06/10/26"], [104, "Servicio digital"], [300, "684422"], [504, "U$S 10,00"]]),
        row(2, [[104, "0131158660"]]),
        row(2, [[103, "Subtotal de TITULAR SINTETICO"], [398, "$ 150,00"], [497, "U$S 10,00"]]),
        row(3, [[42, "Impuestos, intereses y percepciones"]]),
        row(3, [[45, "29/10/26"], [104, "Iva rg 4240 21%( 100,00)"], [409, "$ 21,00"]]),
        row(3, [[104, "Db.rg 5617 30% ( 1000,00 )"], [403, "$ 300,00"]]),
        row(3, [[54, "Total a pagar"], [400, "$ 471,00"], [498, "U$S 10,00"]]),
        row(3, [[54, "Mínimo a pagar"], [400, "$ 50,00"]]),
    ];
    it("detecta, valida la cadena, hereda fechas, agrega códigos sueltos y clasifica", () => {
        expect(detectCardFormat(rows)).toBe("CARD_SANTANDER");
        const p = parseCardStatement(rows);
        expect(p.errors).toEqual([]);
        expect([p.brand, p.accountRef, p.closeDate, p.dueDate, p.exchangeRate?.toString()]).toEqual(["Visa", "1111111111", "2026-10-29", "2026-11-11", "1550"]);
        expect(sum(p)).toEqual([
            ["2026-03-11", "Comercio cuotas", "8/9", "100.00", "0.00", "INSTALLMENT"],
            ["2026-03-11", "Otro comercio", "2/12", "50.00", "0.00", "INSTALLMENT"],
            ["2026-10-06", "Servicio digital 0131158660", "", "0.00", "10.00", "PURCHASE"],
            ["2026-10-29", "Iva rg 4240 21%( 100,00)", "", "21.00", "0.00", "TAX"],
            ["2026-10-29", "Db.rg 5617 30% ( 1000,00 )", "", "300.00", "0.00", "TAX"],
        ]);
    });
    it("si no cierra, lo informa con el detalle", () => {
        const bad = rows.map((r) => (r.text.startsWith("Total a pagar  $ 471") ? row(3, [[54, "Total a pagar"], [400, "$ 470,00"], [498, "U$S 10,00"]]) : r));
        expect(parseCardStatement(bad).errors.map((e) => e.message)).toEqual([expect.stringContaining("no cierra en pesos")]);
    });
});

describe("Galicia (Visa / Mastercard)", () => {
    const rows = [
        row(1, [[73, "Resumen N° 000000000001"]]),
        row(1, [[73, "Tarjeta Crédito"], [155, "MASTERCARD BLACK"]]),
        row(1, [[320, "CONSUMIDOR FINAL"], [453, "CUIT Banco: 30-50000173-5"]]),
        row(1, [[34, "DOMICILIO SINTETICO"], [320, "N° de Socio: 1234567-0-4"], [453, "Sucursal: 082"]]),
        row(1, [[227, "01-Oct-26"], [284, "09-Oct-26"], [340, "29-Oct-26"], [397, "11-Nov-26"], [453, "26-Nov-26"], [510, "04-Dic-26"]]),
        row(1, [[39, "CONSOLIDADO"], [469, "PESOS"], [540, "DÓLARES"]]),
        row(1, [[80, "SALDO ANTERIOR"], [451, "500,00"], [561, "0,00"]]),
        row(1, [[23, "09-Oct-26"], [80, "SU PAGO"], [339, "-500,00"], [447, "-500,00"]]),
        row(1, [[80, "TOTAL CONSUMOS DEL MES"], [452, "300,00"], [561, "0,00"]]),
        row(1, [[80, "IMPUESTO DE SELLOS"], [461, "3,60"]]),
        row(1, [[38, "TOTAL A PAGAR"], [449, "303,60"], [560, "0,00"]]),
        row(1, [[23, "DETALLE DEL CONSUMO"]]),
        row(1, [[23, "DEBITOS AUTOMATICOS"]]),
        row(1, [[23, "16-Oct-26"], [80, "SEGURO SINTETICO"], [364, "01794"], [461, "100,00"]]),
        row(1, [[23, "18-07-26"], [74, "*"], [86, "COMERCIO EN CUOTAS"], [325, "04/06"], [366, "676132"], [457, "200,00"]]),
        row(1, [[86, "TARJETA 5792 Total Consumos de ADICIONAL SINTETICO"], [454, "200,00"], [561, "0,00"]]),
        row(1, [[23, "SUBTOTAL"], [449, "300,00"], [560, "0,00"]]),
    ];
    it("detecta, toma los sellos del consolidado y las cuotas nn/nn", () => {
        expect(detectCardFormat(rows)).toBe("CARD_GALICIA");
        const p = parseCardStatement(rows);
        expect(p.errors).toEqual([]);
        expect([p.brand, p.accountRef, p.closeDate, p.dueDate]).toEqual(["MASTERCARD BLACK", "123456704", "2026-10-29", "2026-11-11"]);
        expect(sum(p)).toEqual([
            ["2026-10-16", "SEGURO SINTETICO", "", "100.00", "0.00", "PURCHASE"],
            ["2026-07-18", "COMERCIO EN CUOTAS", "4/6", "200.00", "0.00", "INSTALLMENT"],
            ["2026-10-29", "IMPUESTO DE SELLOS", "", "3.60", "0.00", "TAX"],
        ]);
    });
});

describe("Banco Nación Mastercard / Nativa", () => {
    const rows = [
        row(1, [[416, "CUIT Entidad:"], [499, "30-50001091-2"]]),
        row(1, [[416, "MASTERCARD PLATINUM"]]),
        row(1, [[416, "N° de Socio"], [499, "071-0000000-0-3"]]),
        row(1, [[14, "Estado de cuenta al :"], [113, "22-Oct-26"], [198, "Saldo actual:"], [252, "$"], [286, "1.300,00"]]),
        row(1, [[14, "Vencimiento actual"], [82, ":"], [113, "04-Nov-26"]]),
        row(1, [[14, "Cierre Anterior"], [85, ":"], [113, "24-Sep-26"], [156, "Compras Anteriores:"], [232, "$"], [251, "2.000,00"], [303, "U$S"], [346, "0,00"]]),
        row(1, [[28, "RESUMEN CONSOLIDADO"], [311, "PESOS"], [388, "DOLAR"]]),
        row(1, [[28, "07-Oct-26"], [91, "SU PAGO"], [316, "-2000,00"]]),
        row(1, [[91, "SALDO ACTUAL"], [321, "1300,00"], [441, "0,00"]]),
        row(1, [[28, "DETALLE DEL MES"], [278, "NRO"], [297, "CUPON"], [393, "PESOS"], [470, "DOLAR"]]),
        row(1, [[91, "COMPRAS DEL"], [149, "MES"]]),
        row(1, [[28, "03-Oct-26"], [91, "MERPAGO*SINTETICO"], [167, "10/26"], [297, "03839"], [383, "1000,00"]]),
        row(1, [[91, "CUOTAS DEL MES"]]),
        row(1, [[28, "02-Mar-26"], [91, "NSS*FERRETERIA"], [164, "SINTETICA"], [254, "08/12"], [297, "01516"], [379, "300,00"]]),
        row(1, [[124, "TOTAL"], [153, "TITULAR"], [369, "1300,00"], [475, "0,00"]]),
    ];
    it("toma el saldo anterior del encabezado e importes sin separador de miles", () => {
        expect(detectCardFormat(rows)).toBe("CARD_BNA_MC");
        const p = parseCardStatement(rows);
        expect(p.errors).toEqual([]);
        expect([p.closeDate, p.dueDate, p.accountRef]).toEqual(["2026-10-22", "2026-11-04", "071000000003"]);
        expect(sum(p)).toEqual([
            ["2026-10-03", "MERPAGO*SINTETICO 10/26", "", "1000.00", "0.00", "PURCHASE"],
            ["2026-03-02", "NSS*FERRETERIA SINTETICA", "8/12", "300.00", "0.00", "INSTALLMENT"],
        ]);
    });
});

describe("Banco Nación Visa", () => {
    const rows = [
        row(1, [[378, "VISA PLATINUM"], [485, "PAGINA:"]]),
        row(1, [[378, "CUIT:"], [450, "30"], [460, "50001091"], [488, "2"]]),
        row(1, [[378, "N DE CUENTA:"], [450, "1200000000"]]),
        row(1, [[90, "TITULAR SINTETICO"], [322, "CIERRE ACTUAL: 22 Oct 26"]]),
        row(1, [[90, "DOMICILIO"], [323, "VENCIMIENTO"], [382, "SALDO $"]]),
        row(1, [[90, "9405 PROV"], [345, "04 Nov 26"], [380, "500,00"], [431, "6,99"]]),
        row(1, [[19, "VTO. ANTERIOR"], [108, "07 Oct 26"], [152, "SALDO ANTERIOR"], [223, "$"], [262, "1000,00"], [314, "U$S"], [369, "6,99"]]),
        row(1, [[68, "FECHA"], [100, "COMPROBANTE"], [181, "DETALLE DE TRANSACCION"], [429, "PESOS"], [494, "DOLARES"]]),
        row(1, [[168, "SALDO"], [192, "ANTERIOR"], [409, "1.000,00"], [514, "6,99"]]),
        row(1, [[71, "07.10.26"], [168, "SU"], [180, "PAGO"], [200, "EN"], [212, "PESOS"], [280, "10.600,00 TC1517,000"], [409, "1.000,00-"], [514, "6,99-"]]),
        row(1, [[71, "17.04.26"], [124, "000184*"], [168, "COMERCIO"], [284, "Cuota"], [313, "07/20"], [421, "400,00"]]),
        row(1, [[71, "07.10.26"], [124, "600312K"], [168, "GOOGLE"], [196, "*Servicio"], [236, "USD"], [317, "6,99"], [514, "6,99"]]),
        row(1, [[71, "22.10.26"], [168, "DB.RG"], [192, "5617"], [216, "30%"], [232, "("], [248, "333,33 )"], [421, "100,00"]]),
        row(1, [[305, "SALDO ACTUAL"], [381, "$"], [417, "500,00"], [465, "U$S"], [514, "6,99"]]),
    ];
    it("signo al final, cuota «Cuota nn/nn», dólares por columna y tipo de cambio del pago", () => {
        expect(detectCardFormat(rows)).toBe("CARD_BNA_VISA");
        const p = parseCardStatement(rows);
        expect(p.errors).toEqual([]);
        expect([p.closeDate, p.dueDate, p.exchangeRate?.toString(), p.previous.ars.toFixed(2), p.payments.usd.toFixed(2)]).toEqual(["2026-10-22", "2026-11-04", "1517", "1000.00", "-6.99"]);
        expect(sum(p)).toEqual([
            ["2026-04-17", "COMERCIO", "7/20", "400.00", "0.00", "INSTALLMENT"],
            ["2026-10-07", "GOOGLE *Servicio USD 6,99", "", "0.00", "6.99", "PURCHASE"],
            ["2026-10-22", "DB.RG 5617 30% ( 333,33 )", "", "100.00", "0.00", "TAX"],
        ]);
    });
});

it("Visa Signature Hipotecario controla pesos y dólares por separado", () => {
    const p = parseCardStatement([
        row(1, [[378,"VISA SIGNATURE"]]), row(1, [[482,"SIGNATURE"],[514,"BH"]]),
        row(1, [[378,"N DE CUENTA:"],[450,"111111"]]), row(1, [[322,"CIERRE ACTUAL: 05 Nov 26"]]),
        row(1, [[323,"VENCIMIENTO"],[382,"SALDO $"]]), row(1, [[345,"13 Nov 26"]]),
        row(1, [[181,"DETALLE DE TRANSACCION"]]), row(1, [[168,"SALDO ANTERIOR"],[417,"10,00"]]),
        row(1, [[71,"01.11.26"],[168,"SU PAGO"],[417,"10,00-"]]),
        row(1, [[71,"02.11.26"],[168,"COMERCIO"],[417,"100,00"]]),
        row(1, [[71,"03.11.26"],[168,"SERVICIO"],[510,"15,00"]]),
        row(1, [[305,"SALDO ACTUAL"],[417,"100,00"],[510,"15,00"]]),
    ]);
    expect(p.errors).toEqual([]);
    expect(p.items).toHaveLength(2);
    expect(p.dueDate).toBe("2026-11-13");
    expect(p.total.usd.toString()).toBe("15");
});

import { it, expect } from "vitest";
import * as XLSX from "xlsx";
import { parseBankSheet, sheetExtension } from "@/lib/bank-statements/sheet";

function file(rows: string[][], bookType: "xls" | "xlsx") {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Detalle");
    return new Uint8Array(XLSX.write(book, { type: "array", bookType }));
}

it("Santa Cruz exige apertura y reconstruye el saldo sin usar el de la cabecera", () => {
    const b = file([["Banco Santa Cruz"], ["Detalle de cuenta"], ["Titular"], ["Cuenta"],
        ["CBU: 0000000000000000000000"], ["Saldo: $ 0.00"], ["Fecha","Concepto","Monto"],
        ["03/08/2026","Pago","$ -1,000.25"], ["02/08/2026","Cobro","$ 900.25"]], "xls");
    expect(sheetExtension(b)).toBe("xls");
    expect(() => parseBankSheet(b)).toThrow(/inicial/);
    const p = parseBankSheet(b,"200,50");
    expect(p.closing.toFixed(2)).toBe("100.50");
    expect(p.movements[0].description).toBe("Cobro");
});

it("Hipotecario controla encadenamiento y suma firmada", () => {
    const rows = [["Movimientos del 01/08/2026 al 31/08/2026"], ["Últimos movimientos CA $ ****0000"],
        ["FECHA","DESCRIPCIÓN","IMPORTE EN $","SALDO EN $"], ["02/08/2026","Pago","-5,00","10,00"],
        ["01/08/2026","Ingreso","10,00","15,00"], ["","TOTAL","5,00"], ["Aviso"], ["Banco Hipotecario"]];
    const b = file(rows,"xlsx");
    expect(sheetExtension(b)).toBe("xlsx");
    expect(parseBankSheet(b).opening.toString()).toBe("5");
    rows[5][2] = "8,00";
    expect(() => parseBankSheet(file(rows,"xlsx"))).toThrow(/total/);
    rows[3][3] = "13,00";
    expect(() => parseBankSheet(file(rows,"xlsx"))).toThrow(/saldo/);
});

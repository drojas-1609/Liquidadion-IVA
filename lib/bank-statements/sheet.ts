import * as XLSX from "xlsx";
import { Prisma } from "@prisma/client";
import { ValidationError } from "../auth/errors";
import { parseMoney, type ParsedStatement } from "./parse";

export function sheetExtension(b: Uint8Array) {
    if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4) return "xlsx";
    if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return "xls";
    return null;
}

function fail(message: string): never { throw new ValidationError(message, "file"); }
function iso(value: string) {
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(value);
    if (!m) fail("Fecha inválida en el extracto.");
    const date = m[3] + "-" + m[2] + "-" + m[1];
    if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) fail("Fecha inexistente.");
    return date;
}
function money(s: string, sc = false) {
    if (!sc) return parseMoney(s) ?? fail("Importe o saldo inválido.");
    if (!/^\$\s*-?(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(s)) fail("Monto inválido en Santa Cruz.");
    return new Prisma.Decimal(s.replace(/[$,\s]/g, ""));
}

export function parseBankSheet(bytes: Uint8Array, openingInput?: string): ParsedStatement {
    let book;
    try { book = XLSX.read(bytes, { type: "array", sheets: 0, sheetRows: 10012 }); }
    catch { fail("No se pudo leer el Excel."); }
    const sheet = book.Sheets[book.SheetNames[0]];
    if (!sheet?.["!ref"] || book.SheetNames.length !== 1) fail("Se requiere una única hoja con movimientos.");
    const range = XLSX.utils.decode_range(sheet["!fullref"] || sheet["!ref"]);
    if (range.e.r >= 10012) fail("Hoja demasiado grande.");
    if (Object.keys(sheet).some(k => !k.startsWith("!") && XLSX.utils.decode_cell(k).c > 3)) fail("Columnas adicionales en el extracto.");
    range.e.c = 3;
    if (Object.values(sheet).some(cell => cell?.f)) fail("Usá el archivo original sin fórmulas.");
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, range, blankrows: false, defval: "" })
        .map(row => row.map(v => String(v).trim()));
    const sc = rows[0]?.[0] === "Banco Santa Cruz" && rows[6]?.slice(0,3).join("|") === "Fecha|Concepto|Monto";
    const period = /^Movimientos del (\S+) al (\S+)$/.exec(rows[0]?.[0]);
    const accountRef = sc ? /^CBU:\s*(\d{22})$/.exec(rows[4]?.[0])?.[1] : /CA \$ \*{4}(\d{4})$/.exec(rows[1]?.[0])?.[1];
    if (!accountRef || (!sc && (!period || !rows.at(-1)?.[0].includes("Banco Hipotecario") ||
        rows[2]?.slice(0,4).join("|") !== "FECHA|DESCRIPCIÓN|IMPORTE EN $|SALDO EN $" || rows.at(-3)?.[1] !== "TOTAL")))
        fail("Formato no reconocido. Usá Movimientos CA del Hipotecario o Detalle de cuenta de Santa Cruz.");
    const data = rows.slice(sc ? 7 : 3, sc ? undefined : -3).reverse();
    if (!data.length || data.length > 10000) fail("El extracto debe tener de 1 a 10.000 movimientos.");
    const dateFrom = iso(period?.[1] ?? data[0][0]);
    const dateTo = iso(period?.[2] ?? data[data.length - 1][0]);
    if (sc && !/^-?\d{1,15}([.,]\d{1,2})?$/.test(openingInput ?? ""))
        fail("Santa Cruz requiere el saldo inicial verificado, sin separadores de miles.");
    const opening = sc ? new Prisma.Decimal(openingInput!.replace(",", ".")) : money(data[0][3]).minus(money(data[0][2]));
    let closing = opening, inflows = new Prisma.Decimal(0), outflows = new Prisma.Decimal(0), last = dateFrom;
    const movements = data.map(([day, description, value, balance], i) => {
        const date = iso(day);
        if (date < last || date > dateTo || !description) fail("Revisá el orden, el período y los conceptos del extracto.");
        last = date;
        const amount = money(value, sc);
        closing = closing.plus(amount);
        if (!sc && !closing.eq(money(balance))) fail("No coincide el saldo del movimiento " + (i+1));
        if (amount.lt(0)) outflows = outflows.plus(amount);
        else inflows = inflows.plus(amount);
        return { date, description, amount, balance: closing, page: 1, seq: i+1, reference: null };
    });
    if (!sc && !closing.minus(opening).eq(money(rows[rows.length-3][2]))) fail("El total de movimientos no coincide.");
    return {
        format: sc ? "SANTA_CRUZ" : "HIPOTECARIO", kind: "BANK", institution: sc ? "Banco Santa Cruz" : "Banco Hipotecario",
        accountRef, holderCuit: null, dateFrom, dateTo, opening, closing, inflows, outflows, movements, errors: [],
        warnings: [sc ? "Saldos reconstruidos desde el inicial ingresado. Verificá el saldo final y el rango de movimientos con el banco antes de confirmar."
            : "Cuenta identificada sólo por los últimos cuatro dígitos. Verificá la cuenta y el saldo inicial inferido antes de confirmar."],
    };
}

import * as XLSX from "xlsx";
import { Prisma } from "@prisma/client";
import { validCuit, validIsoDate } from "../tax-import/common";
import type { IibbImportParse, IibbImportRow } from "./formats";

export interface SirtacClient {
    cuit: string;
    iibbRegistration: string | null;
    jurisdictions: { jurisdictionCode: string }[];
}

const headers = ["Agente", "DDJJ", "Tipo Registro", "Nro Liquidación", "Fecha Liquidación",
    "Fecha Retención", "Cant. Movimientos", "Jur. Informada Operación", "Monto Sujeto Retención",
    "Alicuota Aplicada", "Monto Retenido"];

function fail(message: string): IibbImportParse {
    return {format: "SIRTAC_XLSX", rows: [], fileErrors: [message]};
}

function money(value: unknown) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value >= 1e13) return null;
    const amount = new Prisma.Decimal(value);
    return amount.decimalPlaces() <= 2 ? amount : null;
}

export function readSirtac(file: Uint8Array, period: {year:number; month:number; client?:SirtacClient}): IibbImportParse {
    try {
        const book = XLSX.read(file, {type:"array", sheets:0, sheetRows:5010, cellHTML:false});
        const sheet = book.Sheets[book.SheetNames[0]];
        if (!sheet?.["!ref"] || book.SheetNames.length !== 1 || book.Workbook?.WBProps?.date1904)
            return fail("Usá el Excel original de detalle de retenciones SIRTAC.");
        const range = XLSX.utils.decode_range(sheet["!fullref"] || sheet["!ref"]);
        if (range.e.r >= 5010 || range.e.c > 32) return fail("El Excel supera los límites del detalle SIRTAC.");
        if (Object.keys(sheet).some(key => sheet[key]?.f)) return fail("El detalle SIRTAC no debe contener fórmulas.");
        const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {header:1, raw:true, blankrows:true, range:0});
        const title = String(rows[0]?.[1] ?? "").split("|").map(s=>s.trim());
        if (title.length !== 4 || title[0] !== "Retenciones SIRTAC - Detalle de operaciones informadas" ||
            !headers.every((h,i)=>rows[1]?.[i+1]===h)) return fail("Se requiere el detalle de operaciones informadas de SIRTAC (.xlsx).");
        const client = period.client;
        const cuit = title[1].replace(/-/g,"");
        if (!client || !validCuit(cuit) || cuit !== client.cuit.replace(/[- ]/g,"")) return fail("El CUIT de SIRTAC no coincide con el cliente.");
        const ym = String(period.year)+String(period.month).padStart(2,"0");
        if (title[3] !== ym) return fail("El período de SIRTAC no coincide con el mes abierto.");
        // La jurisdicción de la operación no indica el reparto de la deducción.
        const code = client.jurisdictions[0]?.jurisdictionCode;
        if (client.iibbRegistration !== "LOCAL" || client.jurisdictions.length !== 1 || !/^9(0[1-9]|1\d|2[0-4])$/.test(code))
            return fail("Este detalle requiere un contribuyente local con una jurisdicción. Para Convenio Multilateral falta la distribución por fisco.");
        const parsed: IibbImportRow[] = [];
        let total: Prisma.Decimal | null = null;
        let sum = new Prisma.Decimal(0);
        for (let i=2; i<rows.length; i++) {
            const row = rows[i];
            if (row.every(v=>v==null || v==="")) continue;
            const line=i+1;
            if (total) return fail("Hay datos después del total de SIRTAC.");
            if (row[1] === "Total" && !row[3]) {
                total = money(row[11]);
                if (!total) return fail("Total de SIRTAC inválido.");
                continue;
            }
            const agent = /^(\d{2}-\d{8}-\d)\s+(.+)$/.exec(String(row[1]));
            const agentCuit = agent?.[1].replace(/-/g,"");
            const number = row[4];
            const base = money(row[9]), amount = money(row[11]);
            const origin = String(row[8]);
            const date = typeof row[6]==="number" && Number.isInteger(row[6]) && row[6]>0 && row[6]<100000
                ? new Date((row[6]-25569)*86400000).toISOString().slice(0,10) : "";
            if (!agent || !agentCuit || !validCuit(agentCuit) || agent[2].length>200 ||
                !String(row[2]).includes(" - "+ym+"/") || row[3]!=="1 - Retención" ||
                typeof number!=="string" || !/^\d{1,20}$/.test(number) || !validIsoDate(date) ||
                date.replace("-","").slice(0,6)!==ym || !/^\d{3}$/.test(origin) || !base || !amount)
                return fail("Revisá la fila "+line+" de SIRTAC. Se admiten retenciones positivas del mes.");
            const id = number.replace(/^0+(?=\d)/,"");
            parsed.push({line,status:"OK",messages:["Jurisdicción de la operación "+origin+" · Imputación local "+code],
                type:"SIRTAC",jurisdictionCode:code,agentCuit,agentName:agent[2],date,amount,baseAmount:base,
                voucherNumber:number, voucherKind:null,voucherLetter:null,pointOfSale:null,certificateNumber:null,
                cbu:null,rawBankExtra:null,identity:"SIRTAC|"+agentCuit+"|"+id});
            sum=sum.plus(amount);
        }
        if (!parsed.length || !total?.equals(sum)) return fail("El detalle no coincide con el total de retenciones SIRTAC.");
        return {format:"SIRTAC_XLSX", rows:parsed, fileErrors:[]};
    } catch {
        return fail("No se pudo leer el Excel de SIRTAC. Descargalo nuevamente desde Consultas.");
    }
}

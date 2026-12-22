import { Prisma } from "@prisma/client";
import type { PdfRow } from "../bank-statements/pdf-rows";
import { parseMoney } from "../bank-statements/parse";
import type { ParsedCardStatement, Pair } from "./parse";

const months = "enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre".split(" ");
const zero = new Prisma.Decimal(0);
const empty = (): Pair => ({ ars: zero, usd: zero });
const plus = (a: Pair, b: Pair): Pair => ({ ars: a.ars.plus(b.ars), usd: a.usd.plus(b.usd) });
const same = (a: Pair, b: Pair) => a.ars.eq(b.ars) && a.usd.eq(b.usd);
const money = /[-−]?\s*(?:US)?\$\s*-?\s*[\d.]+,\d{2}/gi;
function amounts(s: string): Pair | null {
    const result = empty();
    const seen = new Set<string>();
    for (const raw of s.match(money) ?? []) {
        const key = /US/i.test(raw) ? "usd" : "ars";
        const value = parseMoney(raw.replace(/US/i, "").replace("−", "-"));
        if (!value || seen.has(key)) return null;
        seen.add(key);
        result[key] = value;
    }
    return seen.size ? result : null;
}
function iso(year: number, month: number, day: number) {
    const d = new Date(Date.UTC(year, month - 1, day));
    return month >= 1 && month <= 12 && d.getUTCDate() === day && day > 0 ? d.toISOString().slice(0, 10) : null;
}
const clean = (s: string) => s.trim().replace(/\s+/g," ").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"");
export function isMpCard(rows: readonly PdfRow[]) {
    const text = clean(rows.map(r=>r.text).join(" "));
    return text.includes("tarjeta de credito") && text.includes("pagos anticipados")
        && text.includes("ajustes y reembolsos") && /mercado pago|mercadolibre s\.r\.l/.test(text);
}

// El PDF identifica al titular pero no contiene PAN, número de socio ni año.
export function mpCard(rows: readonly PdfRow[], period?: string): ParsedCardStatement {
    const lines = rows.map(r=>clean(r.text));
    const text = lines.join(" ");
    const ref = /este resumen pertenece a [^,]+, cuit (\d{2}-?\d{8}-?\d)\b/.exec(text)?.[1].replace(/-/g,"") ?? null;
    const out: ParsedCardStatement = {
        format:"CARD_MP", institution:"Mercado Pago", brand:"Tarjeta de crédito", accountRef:ref,
        closeDate:null, dueDate:null, previous:empty(), payments:empty(), total:empty(), exchangeRate:null,
        items:[], errors:[], warnings:[]
    };
    function fail(message:string, page:number|null=null) { out.errors.push({message,page,seq:null}); }
    if (!ref) fail("No se pudo identificar el CUIT del titular de Mercado Pago.");
    const cycle = /cierre actual (\d{1,2}) de ([a-z]+) vencimiento actual (\d{1,2}) de ([a-z]+)/.exec(text);
    if (!cycle) { fail("Falta el ciclo de facturación de la tarjeta."); return out; }
    const month = months.indexOf(cycle[2])+1, dueMonth = months.indexOf(cycle[4])+1;
    if (!period || !/^20\d\d-(0[1-9]|1[0-2])$/.test(period) || Number(period.slice(5)) !== month) {
        fail("Indicá el año y el mes de cierre de la tarjeta. El PDF indica "+cycle[2]+".");
        return out;
    }
    const year = Number(period.slice(0,4));
    const close = iso(year,month,+cycle[1]), due = iso(year+Number(dueMonth<month),dueMonth,+cycle[3]);
    if (!close || !due || due < close || Date.parse(due)-Date.parse(close)>45*86400000) {
        fail("Revisá el cierre y el vencimiento del resumen."); return out;
    }
    out.closeDate=close;
    out.dueDate=due;
    const sections = ["composicion del saldo del periodo anterior","consumos","impuestos e intereses","pagos anticipados","ajustes y reembolsos"];
    const labels = ["saldo del periodo anterior",...sections.slice(1),"total a pagar"];
    const sums = sections.map(empty);
    const start = lines.indexOf("consolidado"), detail = lines.indexOf("detalle de movimientos");
    if(start<0 || detail<=start){fail("No se encontró el consolidado y el detalle de la tarjeta.");return out;}
    const declared = labels.map(label=>{
        const found=lines.slice(start+1,detail).filter(l=>l.startsWith(label+" "));
        const value=found.length===1?amounts(found[0]):null;
        if(!value)fail("Falta o se repite el importe de "+label+".");
        return value ?? empty();
    });
    out.total=declared[5];
    let section=-1, end=false;
    for(let i=detail+1;i<rows.length;i++){
        const row=rows[i], line=lines[i];
        if(line==="informacion adicional")break;
        if(sections.includes(line)){section=sections.indexOf(line);continue;}
        if(line.startsWith("total a pagar ")){
            const total=amounts(line);
            if(!total || !same(total,out.total))fail("El total del detalle difiere del consolidado.",row.page);
            end=true;break;
        }
        const date=/^(\d{1,2})\/([a-z]{3})\b/.exec(line);
        if(!date){
            if(amounts(line)&&!line.startsWith("subtotal"))fail("Importe sin fecha en el detalle.",row.page);
            continue;
        }
        const value=amounts(line);
        const mm=months.findIndex(m=>m.startsWith(date[2]))+1;
        const day=+date[1];
        const origin=iso(year-Number(mm>month || (mm===month && day>+cycle[1])),mm,day);
        if(!origin || !value || section<0){fail("Movimiento con fecha o importe ilegible.",row.page);continue;}
        sums[section]=plus(sums[section],value);
        if(section===0 || section===3){
            if(section===0&&line.includes("total a pagar del periodo anterior"))out.previous=plus(out.previous,value);
            else if(line.includes("pago")&&value.ars.lte(0)&&value.usd.lte(0))out.payments=plus(out.payments,value);
            else fail("Revisá el concepto del saldo anterior o pago anticipado.",row.page);
            continue;
        }
        const fields=row.cells.slice(1).map(c=>c.text.trim()).filter(t=>!amounts(t));
        const coupon=fields.length>1&&/^\d+$/.test(fields.at(-1)!)?fields.pop()!:null;
        const quota=/^(\d{1,2})\s+de\s+(\d{1,2})$/i.exec(fields.at(-1)??"");
        if(quota)fields.pop();
        const description=fields.join(" ").trim();
        if(!description || (quota&&(+quota[1]<1||+quota[1]>+quota[2]))){
            fail("Descripción o cuota inválida.",row.page);continue;
        }
        const credit=value.ars.lt(0)||value.usd.lt(0);
        // El reembolso se aplica por el importe acreditado, sin abrir un plan de cuotas.
        const installment=quota&&!credit&&section===1?{n:+quota[1],of:+quota[2]}:null;
        out.items.push({seq:out.items.length+1,page:row.page,date:origin,description,coupon,installment,...value,
            kind:section===2?"TAX":credit?"CREDIT":installment?"INSTALLMENT":"PURCHASE"});
    }
    if(!end)fail("Falta el total final del detalle.");
    sums.forEach((v,i)=>{if(!same(v,declared[i]))fail("El detalle de "+labels[i]+" no coincide con el consolidado.");});
    if(!same(sums.reduce(plus,empty()),out.total))fail("El saldo calculado no coincide con el total a pagar.");
    return out;
}

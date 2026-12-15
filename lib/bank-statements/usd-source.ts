import { D, sum, ZERO } from "../decimal";
import { ValidationError } from "../auth/errors";

function fail(message:string):never{throw new ValidationError(message,"usd");}
const iso=(day:string)=>day.replace(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/,(_,d,m,y)=>y+"-"+m.padStart(2,"0")+"-"+d.padStart(2,"0"));
const cash=(value:string)=>D(value.replace(/\./g,"").replace(",","."));
const amount=String.raw`-?(?:\d+|\d{1,3}(?:\.\d{3})+),\d{2}`;
const months="enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre".split(" ");
type Row={date:string;description:string;reference:string;usd:ReturnType<typeof D>;balance:ReturnType<typeof D>};
export function readUsdRows(lines:string[]){
    const all=lines.join("\n");
    const bank=all.match(/CA USD\s*\*{4}(\d{4})/);
    const mp=all.includes("RESUMEN DE TENENCIAS EN DÓLARES")&&/mercadopago\.com/i.test(all);
    if(!!bank===mp)fail("Usá Movimientos CA USD de Hipotecario o el resumen de tenencias en dólares de Mercado Pago.");
    const range=all.match(/Movimientos del (\d\d\/\d\d\/\d{4}) al (\d\d\/\d\d\/\d{4})/);
    const period=all.match(/Del (\d+) de (\w+) al (\d+) de (\w+) de (\d{4})/i);
    if(bank&&(!range||!all.includes("Banco Hipotecario"))||mp&&!period)fail("No se reconoce el período del PDF.");
    const mpDate=(n:number)=>iso(period![n]+"/"+(months.indexOf(period![n+1].toLowerCase())+1)+"/"+period![5]);
    const start=bank?iso(range![1]):mpDate(1),end=bank?iso(range![2]):mpDate(3);
    const pattern=new RegExp(bank?`^(.*?)\\s*?(${amount})\\s+(${amount})$`:`^(.+?)\\s+(\\d+)\\s+US\\$\\s*(${amount})\\s+US\\$\\s*(${amount})$`);
    const groups=new Map<string,Row[]>();
    for(const [i,line] of lines.entries()){
        const d=line.match(/^(\d\d[-/]\d\d[-/]\d{4})\s+(.+)$/);
        if(!d)continue;
        const m=pattern.exec(d[2].trim()),date=iso(d[1]);
        if(!m||date<start||date>end||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)
            fail("Movimiento ilegible o fuera del período en "+d[1]+".");
        const description=m[1].trim()||lines[i-1]?.replace(/\s*\|$/,"").trim();
        if(!description||/^\d\d\//.test(description))fail("Falta el concepto en "+date);
        const group=groups.get(date)??[];
        group.push({date,description:description.replace(/[;\t]/g," "),reference:mp?m[2]:"",usd:cash(m[mp?3:2]),balance:cash(m[mp?4:3])});
        groups.set(date,group);
    }
    if(!groups.size)fail("No se detectaron movimientos.");
    const rows:Row[]=[];
    // Sólo se acepta una secuencia diaria que enlace todos los saldos.
    let next:ReturnType<typeof D>|undefined;
    for(const date of [...groups.keys()].sort().reverse()){
        const original=groups.get(date)!;
        const candidates=bank?[[...original].reverse(),original]:[original];
        const matches=candidates.filter(g=>(!next||g[g.length-1].balance.eq(next))&&g.every((r,i)=>!i||g[i-1].balance.plus(r.usd).eq(r.balance)));
        if(!matches.length||matches.length>1&&original.length>1)fail("Revisá la secuencia de saldos del "+date+".");
        const day=matches[0];
        rows.unshift(...day);
        next=day[0].balance.minus(day[0].usd);
    }
    if(mp){
        const check=(label:string,v:ReturnType<typeof D>)=>{
            const raw=new RegExp(label+":\\s*US\\$\\s*("+amount+")").exec(all)?.[1];
            if(!raw||!cash(raw).eq(v))fail("No coincide "+label+" con el detalle.");
        };
        check("Saldo inicial",next!);check("Saldo final",rows[rows.length-1].balance);
        check("Entradas",sum(rows.map(r=>r.usd.gt(0)?r.usd:ZERO)));
        check("Salidas",sum(rows.map(r=>r.usd.lt(0)?r.usd:ZERO)));
    }
    return {start,end,rows,opening:next!,short:bank?.[1],cuit:all.match(/CUIT\/\s*CUIL:\s*(\d{11})/)?.[1],broker:all.match(/Comitente:\s*(\d+)/)?.[1]};
}
export function monthEndUsd(ym:string){
    if(!/^20\d\d-(0[1-9]|1[012])$/.test(ym))fail("Elegí el mes.");
    return new Date(Date.UTC(+ym.slice(0,4),+ym.slice(5),0)).toISOString().slice(0,10);
}
export function extractMonth(src:ReturnType<typeof readUsdRows>,ym:string){
    const end=monthEndUsd(ym);
    if(src.start>ym+"-01"||src.end<end)fail("El PDF no cubre el mes completo. Última fecha informada "+src.end+".");
    const rows=src.rows.filter(r=>r.date.startsWith(ym));
    const opening=src.rows.filter(r=>r.date<ym+"-01").at(-1)?.balance??src.opening;
    return {usdOpening:opening.toFixed(2),usdClosing:(rows.at(-1)?.balance??opening).toFixed(2),
        text:rows.map(r=>[r.date,r.description,r.usd.toFixed(2),"",r.reference].join("\t")).join("\n")};
}
export function completeRates(ym:string,source:string,closing:string,quotes:Map<string,number>,today="9999-12-31"){
    const notes=new Set<string>();
    const quote=(date:string)=>{
        if(!Number.isFinite(Date.parse(date))||!date.startsWith(ym)||new Date(date).toISOString().slice(0,10)!==date)fail("Fecha fuera del mes o inválida.");
        if(date>today){notes.add("Fecha futura sin cotización "+date);return "";}
        for(let n=0;n<=7;n++){
            const key=new Date(Date.parse(date)-n*86400000).toISOString().slice(0,10);
            const tc=quotes.get(key);
            if(tc&&Number.isFinite(tc)&&tc>0){
                if(n)notes.add(date+" usa la cotización del "+key);
                return D(tc).toFixed(4);
            }
        }
        notes.add("Sin cotización para "+date);
        return "";
    };
    const text=source.split(/\r?\n/).map(l=>{
        if(!l.trim())return "";
        const parts=l.split(l.includes("\t")?"\t":";");
        if(parts.length<3||parts.length>5)fail("Revisá las columnas de los movimientos.");
        if(!parts[3]?.trim())parts[3]=quote(iso(parts[0].trim()));
        return parts.join("\t");
    }).join("\n");
    const rate=closing.trim()||quote(monthEndUsd(ym));
    return {text,rate,notes:[...notes]};
}

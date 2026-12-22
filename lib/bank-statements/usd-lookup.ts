import "server-only";
import type {PrismaClient} from "@prisma/client";
import {ValidationError} from "../auth/errors";
import {pdfRows} from "./pdf-rows";
import {readUsdRows,extractMonth,monthEndUsd,completeRates} from "./usd-source";

export async function usdLookup(db:PrismaClient,organizationId:string,clientId:string,body:Record<string,unknown>){
    const single=body.mode==="bcraTest";
    const date=String(body.date);
    const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Argentina/Buenos_Aires"}).format(new Date());
    if(single&&(!/^20\d{2}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||date>today))
        throw new ValidationError("Elegí una fecha válida hasta hoy.");
    const month=single?date.slice(0,7):String(body.month),end=monthEndUsd(month);
    if(body.mode!=="bcraTest"){
    const account=await db.financialAccount.findFirst({where:{id:String(body.financialAccountId),organizationId,clientId,currency:"USD",active:true,kind:{in:["BANK","WALLET"]}},
        select:{format:true,accountRef:true,accountType:true,client:{select:{cuit:true}}}});
    if(!account)throw new ValidationError("Seleccioná una cuenta en dólares.");
    if(body.mode==="usdPdf"){
        if(typeof body.pdf!=="string"||!body.pdf.startsWith("JVBER")||body.pdf.length>5600000)throw new ValidationError("Elegí un PDF de hasta 4 MB.");
        const rows=await pdfRows(Uint8Array.from(Buffer.from(body.pdf,"base64"))).catch(()=>{throw new ValidationError("No se pudo leer el PDF. Revisá que tenga texto y no esté protegido.");});
        const src=readUsdRows(rows.map(r=>r.text));
        if(src.short){
            if(account.format!=="HIPOTECARIO"||account.accountType!=="CA"||account.accountRef!==src.short)
                throw new ValidationError("Revisá los cuatro dígitos del número de caja de ahorro del Hipotecario en el plan de cuentas.");
        }else if(account.format!=="MERCADOPAGO"||!src.broker||src.cuit!==account.client.cuit.replace(/\D/g,"")){
            throw new ValidationError("Verificá la cuenta de Mercado Pago y el CUIT del titular.");
        }
        const prior=await db.bankStatement.findFirst({where:{organizationId,clientId,financialAccountId:String(body.financialAccountId),format:"USD_MONTH",dateTo:new Date(Date.parse(month+"-01")-86400000)},select:{closing:true}});
        const warning=src.short?"Hipotecario · cuenta terminada en "+src.short+". Verificá el titular.":"Tenencias de Mercado Pago · comitente terminada en "+src.broker?.slice(-4)+". El PDF no acredita una CVU. Confirmá que corresponde a la cuenta contable seleccionada.";
        return {...extractMonth(src,month),opening:prior?.closing.toFixed(2)??"",warning};
    }
    }
    if(typeof body.text!=="string"||body.text.length>500000||typeof body.rate!=="string")throw new ValidationError("Revisá el detalle.");
    const start=new Date(Date.parse(single?date:month+"-01")-7*86400000).toISOString().slice(0,10);
    if(month>today.slice(0,7))throw new ValidationError("El mes todavía no comenzó.");
    const until=single?date:end>today?today:end;
    const quotes=new Map<string,number>();
    try{
        const res=await fetch("https://api.bcra.gob.ar/estadisticascambiarias/v1.0/Cotizaciones/USD?fechadesde="+start+"&fechahasta="+until,
            {signal:AbortSignal.timeout(9000),redirect:"error",...(body.mode==="bcraTest"?{cache:"no-store" as const}:{next:{revalidate:3600}})});
        if(!res.ok)throw Error();
        const data=await res.json();
        if(data.status!==200||!Array.isArray(data.results))throw Error();
        for(const r of data.results){
            const v=r.detalle?.find((q:{codigoMoneda:string})=>q.codigoMoneda==="USD")?.tipoCotizacion;
            if(typeof r.fecha==="string"&&/^20\d{2}-\d{2}-\d{2}$/.test(r.fecha)&&Number.isFinite(Date.parse(r.fecha))&&new Date(r.fecha).toISOString().slice(0,10)===r.fecha&&r.fecha>=start&&r.fecha<=until&&typeof v==="number"&&Number.isFinite(v)&&v>0)quotes.set(r.fecha,v);
        }
        if(!quotes.size)throw Error();
    }catch{throw new ValidationError("No se obtuvieron cotizaciones del BCRA. Podés completar los valores manualmente o volver a intentar.");}
    if(single){
        const effective=[...quotes.keys()].sort().at(-1)!;
        return {date:effective,rate:quotes.get(effective)!.toFixed(4)};
    }
    return completeRates(month,body.text,body.rate,quotes,today);
}

import * as XLSX from "xlsx";
import { crc32, inflateRawSync } from "node:zlib";
import { Prisma } from "@prisma/client";
import { validCuit, validIsoDate } from "../tax-import/common";
import { parseIibbDeductions, type IibbImportParse, type IibbImportRow } from "./formats";
import { readSirtac, type SirtacClient } from "./sirtac";

type Period = {year:number; month:number; client?:SirtacClient};
const fail = (message:string):never => {throw new Error(message);};
const limit = 4*1024*1024;

// Leer en memoria, sin extraer rutas al disco. El directorio distingue ZIP de XLSX.
function archive(bytes:Uint8Array) {
    const b=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const end=b.length-22;
    if(end<0 || b.readUInt32LE(end)!==0x06054b50) return fail("ZIP incompleto o con comentario. Usá el original.");
    const count=b.readUInt16LE(end+10);
    if(!count || count>100) return fail("Cantidad de archivos no admitida.");
    let pos=b.readUInt32LE(end+16), sum=0;
    const files=new Map<string,()=>Buffer>();
    for(let i=0;i<count;i++){
        if(pos+46>end||b.readUInt32LE(pos)!==0x02014b50) return fail("Directorio ZIP inválido.");
        const method=b.readUInt16LE(pos+10), crc=b.readUInt32LE(pos+16);
        const size=b.readUInt32LE(pos+20), raw=b.readUInt32LE(pos+24);
        const n=b.readUInt16LE(pos+28), local=b.readUInt32LE(pos+42);
        const name=b.toString("utf8",pos+46,pos+46+n);
        sum+=raw;
        if(files.has(name)||sum>limit*4||b.readUInt16LE(pos+8)&1||![0,8].includes(method))return fail("ZIP duplicado, cifrado o demasiado grande.");
        files.set(name,()=>{
            if(local+30>end||b.readUInt32LE(local)!==0x04034b50||raw>limit)return fail("Entrada ZIP inválida.");
            const start=local+30+b.readUInt16LE(local+26)+b.readUInt16LE(local+28);
            if(start+size>end)return fail("Archivo truncado.");
            const data=b.subarray(start,start+size);
            const result=method===8?inflateRawSync(data,{maxOutputLength:limit}):data;
            if(result.length!==raw||crc32(result)!==crc)return fail("Falló el control de integridad del ZIP.");
            return result;
        });
        pos+=46+n+b.readUInt16LE(pos+30)+b.readUInt16LE(pos+32);
    }
    return files;
}

function localSC(p:Period){
    if(p.client?.iibbRegistration!=="LOCAL"||p.client.jurisdictions.length!==1||p.client.jurisdictions[0].jurisdictionCode!=="920")
        fail("Este archivo de ASIP corresponde a IIBB local de Santa Cruz.");
}

function excel(bytes:Uint8Array,p:Period):IibbImportParse {
    const book=XLSX.read(bytes,{type:"array",sheets:0,sheetRows:5002,cellHTML:false});
    const sheet=book.Sheets["Retenciones y percepciones"];
    if(!sheet)return readSirtac(bytes,p);
    localSC(p);
    const range=XLSX.utils.decode_range(sheet["!fullref"]||sheet["!ref"]);
    if(book.SheetNames.length!==1||range.e.r>5000||range.e.c>12||Object.keys(sheet).some(k=>sheet[k]?.f))
        return fail("Usá el Excel original de ASIP, sin fórmulas ni hojas adicionales.");
    const [head,...data]=XLSX.utils.sheet_to_json<unknown[]>(sheet,{header:1,raw:true,blankrows:true});
    if(head.join("|")!=="CUIL/CUIT|RAZÓN SOCIAL|RÉGIMEN|FECHA OPERACIÓN|BASE IMPONIBLE|ALÍCUOTA|MONTO RETENIDO|SUBTRIBUTO|N° DE LIQUIDACIÓN SIRTAC")
        return fail("Columnas de ASIP no reconocidas.");
    const rows:IibbImportRow[]=[];
    const seen=new Map<string,number>();
    data.forEach((a,i)=>{
        if(!a.length)return;
        const line=i+2, agentCuit=String(a[0]).replace(/-/g,"");
        const date=String(a[3]).replace(/^(\d\d)\/(\d\d)\/(\d{4})$/,"$3-$2-$1");
        const tac=a[2]==="DJ AG. RETENCION SIRTAC";
        const number=String(a[8]??"");
        if(!validCuit(agentCuit)||!validIsoDate(date)||a[7]!=="IIBB - DIRECTO"||
            (tac?!/^\d{1,15}$/.test(number):!["DJ MENSUAL PERCEPCIONES","DJ AG.PERCEPCION SIRCAR"].includes(String(a[2])))||
            typeof a[6]!=="number"||typeof a[4]!=="number")return fail("Revisá los datos de ASIP en la fila "+line);
        const amount=new Prisma.Decimal(a[6]),baseAmount=new Prisma.Decimal(a[4]);
        if(!amount.gt(0)||amount.decimalPlaces()>2||baseAmount.lt(0)||baseAmount.decimalPlaces()>2)
            return fail("Importe no admitido en la fila "+line);
        const base="PSC|"+agentCuit+"|"+date+"|"+amount.toFixed(2);
        const ordinal=(seen.get(base)??0)+1;
        seen.set(base,ordinal);
        rows.push({line,status:"OK",messages:tac?[]:["Sin número. Cruzar por agente, fecha e importe."],
            type:tac?"SIRTAC":"PERCEPCION IIBB",jurisdictionCode:"920",agentCuit,agentName:String(a[1]).slice(0,200),
            date,amount,baseAmount,voucherKind:null,voucherLetter:null,pointOfSale:null,voucherNumber:tac?number:null,
            certificateNumber:tac?number.padStart(15,"0"):null,cbu:null,rawBankExtra:null,
            identity:tac?"SIRTAC|"+agentCuit+"|"+number.replace(/^0+(?=\d)/,""):base+"|"+ordinal});
    });
    return {format:"ASIP_EXCEL",rows,fileErrors:[]};
}

function zip(files:ReturnType<typeof archive>,p:Period):IibbImportParse {
    const names=["percepcionesExport.txt","retencionesExport.txt","retencionesBancariasExport.txt","percepcionesAduanerasExport.txt"];
    if(!files.has(names[0])||[...files.keys()].some(k=>!names.includes(k)))return fail("El ZIP no corresponde a una descarga de ASIP.");
    const lines=(key:number)=>(files.get(names[key])?.().toString("utf8")??"").split(/\r?\n/).filter(Boolean);
    if(lines(2).length||lines(3).length)return fail("Hay registros bancarios o aduaneros. Revisá e importá los TXT por separado.");
    const perc=lines(0),ret=lines(1);
    if(perc.length+ret.length>5000)return fail("Máximo 5000 filas por archivo.");
    const cm=perc[0]?.length===51;
    if(!cm)localSC(p);
    if(cm&&ret.length) return fail("El ZIP contiene retenciones en un diseño no verificado. Revisá los TXT.");
    const codes:string[]=[];
    const normalized=perc.map((l,i)=>{
        if(cm){
            const m=/^(90[1-9]|91\d|92[0-4])(\d{2}-\d{8}-\d)(\d\d\/\d\d\/\d{4})(\d{4})(\d{8})([FRCD])([ABCEM])(-?\d+,\d{2})$/.exec(l);
            if(!m||l.length!==51||!p.client?.jurisdictions.some(j=>j.jurisdictionCode===m[1]))
                return fail("Jurisdicción o diseño SIFERE inválido en la línea "+(i+1));
            codes.push(m[1]);
            const amount=m[8].startsWith("-")?"-"+m[8].slice(1).padStart(14,"0"):m[8].padStart(15,"0");
            return m[3]+m[2].replace(/-/g,"")+("ABCEM".indexOf(m[7])+1)+("FRCD".indexOf(m[6])+1)+m[4]+"-"+m[5]+"  "+amount;
        }
        if(l.length!==53)return fail("Línea DIU inválida.");
        const raw=l.slice(23,38).trim();
        // ASIP entrega 61 + A y el número, o 11 con número compacto.
        const n=l.slice(21,23)==="61"&&/^A\d{9,12}$/.test(raw)?raw.slice(1):l.slice(21,23)==="11"&&/^\d{9,12}$/.test(raw)?raw:null;
        return n?l.slice(0,21)+"11"+n.slice(0,-8).padStart(4,"0")+"-"+n.slice(-8)+"  "+l.slice(38):l;
    });
    const rows:IibbImportRow[]=[];
    for(const group of [normalized,ret]){
        if(!group.length)continue;
        const result=parseIibbDeductions(Buffer.from(group.join("\n")));
        if(result.format!==(group===ret?"SANTA_CRUZ_RETENCIONES":"SANTA_CRUZ_PERCEPCIONES")||result.fileErrors.length)
            return fail("Diseño de deducciones no reconocido.");
        rows.push(...result.rows);
    }
    if(cm){
        const seen=new Map<string,number>();
        rows.forEach((r,i)=>{
            r.jurisdictionCode=codes[i];
            const base="PSC|"+r.agentCuit+"|"+r.date+"|"+r.amount?.toFixed(2);
            const key=codes[i]+base;
            seen.set(key,(seen.get(key)??0)+1);
            r.identity=base+"|"+seen.get(key);
        });
    }
    return {format:cm?"ASIP_SIFERE":"ASIP_DIU",rows,fileErrors:[]};
}

export function readIibbArchive(file:Uint8Array,p:Period):IibbImportParse {
    try {
        const files=archive(file);
        const result=files.has("xl/workbook.xml")?excel(file,p):zip(files,p);
        if(result.fileErrors.length)return result;
        if(!result.rows.length)return fail("No hay deducciones en el archivo.");
        const ym=p.year+"-"+String(p.month).padStart(2,"0");
        if(result.rows.some(r=>r.status==="ERROR"||r.date?.slice(0,7)!==ym))
            return fail("Revisá el mes abierto y las filas del archivo. Hay fechas de otro período o datos inválidos.");
        return result;
    } catch(e){
        return {format:null,rows:[],fileErrors:[e instanceof Error?e.message:"No se pudo leer el archivo."]};
    }
}

import {createHash} from "node:crypto";
import {PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber, PDFRawStream, decodePDFRawStream} from "pdf-lib";
import {pdfRows} from "./bank-statements/pdf-rows";
import {JURISDICTIONS} from "./iibb/jurisdictions";
import type {Amounts} from "./filing-check";
import {glyphs} from "./filing-glyphs";

// ARCA incrusta una fuente Type3 sin ToUnicode. El código de cada dígito
// cambia en cada PDF. Identificar el dibujo exacto, nunca inferir por orden.
async function decodeArca(bytes:Uint8Array,rows:string[]){
    const doc=await PDFDocument.load(bytes);
    if(doc.getPageCount()!==1)return [];
    const fonts=doc.getPage(0).node.Resources()?.lookup(PDFName.of("Font"),PDFDict);
    if(!fonts||fonts.keys().length!==1)return [];
    const font=fonts.lookup(fonts.keys()[0],PDFDict);
    const procs=font.lookup(PDFName.of("CharProcs"),PDFDict);
    const diff=font.lookup(PDFName.of("Encoding"),PDFDict).lookup(PDFName.of("Differences"),PDFArray);
    const map=new Map<number,string>();
    let index=0;
    for(const part of diff.asArray()){
        if(part instanceof PDFNumber){index=part.asNumber();continue;}
        if(!(part instanceof PDFName)||index>255)return [];
        const stream=procs.lookup(part);
        if(!(stream instanceof PDFRawStream))return [];
        const hash=createHash("sha256").update(decodePDFRawStream(stream).decode()).digest("hex").slice(0,16);
        map.set(index++,glyphs[hash]??"?");
    }
    return rows.map(row=>Array.from(row.replace(/ /g,""),c=>map.get(c.charCodeAt(0))??"?").join(""));
}
function norm(s:string){return s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase().replace(/\s+/g," ").trim();}
function amount(s:string){
    if(/^(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}$/.test(s))return s.replace(/\./g,"").replace(",",".");
    if(/^(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}$/.test(s))return s.replace(/,/g,"");
    return "";
}
export type FilingScope={tax:string;cuit:string;period:string;codes:string[];cm:boolean};
export function parseFiling(lines:string[],scope:FilingScope):{values:Amounts;notice?:string;error?:string}{
    const rows=lines.map(norm);
    const text=rows.join(" ");
    const values:Amounts={};
    const manual={values:{} as Amounts,notice:"Lectura incompleta. Verificá el PDF y completá los saldos manualmente."};
    const blocked=(error:string)=>({values:{},error});
    const plain2051=rows[0]==="CUIT DENOMINACION" && rows[2]==="PERIODO SECUENCIA" && /\bF[. ]*2051\b/.test(text);
    const arca=plain2051||rows.some(r=>r.startsWith("CU?TDENOMINACION"))&&rows.some(r=>r.includes("2051."));
    const iva=arca||/\bF[. ]*2051\b/.test(text);
    const cm=/\bCM[- ]?03\b/.test(text);
    const local=/\b5680\b/.test(text)&&text.includes("INGRESOS BRUTOS");
    if(/\bCM[- ]?05\b/.test(text))return blocked("Adjuntá la DDJJ mensual CM03, no la anual CM05.");
    if(!iva&&!cm&&!local)return manual;
    if(Number(iva)+Number(cm)+Number(local)!==1||iva!==(scope.tax==="IVA")||(!iva&&cm!==scope.cm))return blocked("El formulario no corresponde a esta liquidación.");
    const ids=arca?[rows[1]?.match(/^(\d{2}-?\d{8}-?\d)/)?.[1]]:Array.from(text.matchAll(/CUIT\s*:?\s*(\d{2}[- ]?\d{8}[- ]?\d)/g),m=>m[1]);
    const periods=arca?[rows[3]?.match(/^(\d{6})/)?.[1]]:Array.from(text.matchAll(/(?:ANTICIPO|PERIODO(?: FISCAL)?)\s*:?\s*(\d{6}|\d{2}\/\d{4})\b/g),m=>m[1].replace(/^(\d{2})\/(\d{4})$/,"$2$1"));
    if(ids.some(v=>v&&v.replace(/\D/g,"")!==scope.cuit.replace(/\D/g,"")))return blocked("El CUIT del PDF no coincide con el cliente.");
    if(periods.some(p=>p&&p!==scope.period))return blocked("El período de la DDJJ no coincide.");
    if(/BORRADOR|VISTA PREVIA|NO PRESENTADA|ESTADO: (?:ABIERTA|PENDIENTE)/.test(text))return blocked("Seleccioná la declaración presentada.");
    if(!ids[0]||!periods[0]||!/(FECHA *DE *PRESENTACION|ESTADO: PRESENTADA)/.test(text))return manual;
    if(cm){
        if(!text.includes("A FAVOR FISCO")||!text.includes("A PAGAR"))return manual;
        const seen=new Set<string>();
        for(const row of rows){
            const parts=row.split("$").map(v=>v.trim());
            if(parts.length<2||parts[0].startsWith("TOTAL"))continue;
            const code=parts[0]==="CABA"?"901":JURISDICTIONS.find(j=>norm(j.name)===parts[0])?.code;
            if(!code||parts.length!==7||seen.has(code))return {values:{},notice:manual.notice};
            if(!scope.codes.includes(code))return blocked("La DDJJ incluye otra jurisdicción. Revisá la ficha.");
            seen.add(code);
            values[code+" a favor"]=amount(parts[4]);
            values[code+" a pagar"]=amount(parts[6]);
        }
        if(seen.size!==scope.codes.length)return blocked("Faltan jurisdicciones en el CM03. Revisá el formulario y la ficha.");
    }else{
        const get=(pattern:RegExp)=>{
            const matches=rows.map(r=>r.replace(/ /g,"")).filter(r=>pattern.test(r));
            if(plain2051 && matches.length===2 && matches[0]===matches[1] && matches[0].startsWith("SALDOTECNICOAFAVORDELCONTRIBUYENTE$"))matches.pop();
            return matches.length===1?amount(matches[0].split("$")[1]??""):"";
        };
        if(local){
            if(scope.codes.length!==1||scope.codes[0]!=="920")return blocked("Revisá la jurisdicción del F.5680.");
            values["920 a pagar"]=get(/^SALDOAFAVORDEDGR\$/);
            values["920 a favor"]=get(/^SALDOAFAVORDELCONTRIBUYENTE\$/);
        }else{
            values["IVA técnico a favor"]=get(/^SALDOTECNICOAFAVORDELCONTRIBUYENTE\$/);
            values["IVA libre"]=get(/^SALDODELIBREDISPONIBILIDADAFAVORDELCONTRIBUYENTEDELPERI?ODO\$/);
            values["IVA a pagar"]=get(/^SALDODEIMPUESTOAFAVORDE(?:ARCA|C)\$/);
            // En el diseño Type3 verificado se imprime sólo el resultado final aplicable.
            if(arca && !values["IVA técnico a favor"] && rows.some(r=>r.startsWith("SALDOTECNICOAFAVORDEC$") && amount(r.split("$")[1])) && !rows.some(r=>r.startsWith("SALDOTECNICOAFAVORDELCONTRIBUYENTE$")))
                values["IVA técnico a favor"]="0.00";
            if(arca&&(!plain2051||!rows.some(r=>r.startsWith("SALDO DE IMPUESTO A FAVOR DE ARCA")&&!r.includes("$")))&&rows.map(r=>r.replace(/ /g,"")).filter(r=>r.startsWith("SALDODE")&&r.includes("$")).length===1){
                if(values["IVA a pagar"])values["IVA libre"]="0.00";
                else if(values["IVA libre"])values["IVA a pagar"]="0.00";
            }
        }
    }
    if(!Object.values(values).every(Boolean))return manual;
    for(const key of Object.keys(values)){
        if(key.endsWith(" a pagar") && Number(values[key])>0 &&
            Number(values[key==="IVA a pagar"?"IVA libre":key.slice(0,3)+" a favor"])>0)return manual;
    }
    return {values,notice:"Saldos leídos. Comparalos con la DDJJ antes de confirmar."};
}
export async function readFiling(bytes:Uint8Array,scope:FilingScope){
    let rows=(await pdfRows(bytes)).map(r=>r.text);
    if(rows[0]?.includes("\u0000"))rows=await decodeArca(bytes,rows);
    return parseFiling(rows,scope);
}

import {it,expect} from "vitest";
import {Prisma} from "@prisma/client";
import {zipOne} from "./helpers/libro-iva-synth";
import {buildIibbImportPreview} from "@/lib/iibb-import/service";
import {iibbDestination} from "@/lib/iibb-export/destination";
import {statementMatches} from "@/lib/iibb-statement";
import {cuitCheckDigit} from "@/lib/cuit";
import * as XLSX from "xlsx";

const agent="3099999999"+cuitCheckDigit("3099999999");
const formatted=agent.slice(0,2)+"-"+agent.slice(2,10)+"-"+agent.slice(-1);
const client={cuit:agent,iibbRegistration:"LOCAL",jurisdictions:[{jurisdictionCode:"920"}]};
const scope={month:11,year:2026,client};
const archive=(text:string,bad=false)=>zipOne("percepcionesExport.txt",Buffer.from(text),{breakCrc:bad});
const line="920"+formatted+"05/11/2026000700000345FA00000010,25";
const preview=(data:Uint8Array,p=scope)=>buildIibbImportPreview(data,p,new Map(),"p",true);

it("DIU, SIFERE y recibidas tienen una identidad común",()=>{
    const sheet=XLSX.utils.aoa_to_sheet([
        ["CUIL/CUIT","RAZÓN SOCIAL","RÉGIMEN","FECHA OPERACIÓN","BASE IMPONIBLE","ALÍCUOTA","MONTO RETENIDO","SUBTRIBUTO","N° DE LIQUIDACIÓN SIRTAC"],
        [formatted,"EJEMPLO","DJ AG.PERCEPCION SIRCAR","05/11/2026",1025,1,10.25,"IIBB - DIRECTO"],
        [formatted,"EJEMPLO","DJ AG. RETENCION SIRTAC","06/11/2026",200,1,2,"IIBB - DIRECTO","1234"]
    ]);
    const book=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,sheet,"Retenciones y percepciones");
    const x=preview(XLSX.write(book,{type:"buffer",bookType:"xlsx"}));
    expect(x.importableTotal).toBe("10.25");
    expect(x.excludedTotal).toBe("2.00");
    for(const txt of [line,"05/11/2026"+agent+"61A700000345     000000000010,25","05/11/2026"+agent+"11000700000345   000000000010,25"]){
        const r=preview(archive(txt));
        if (txt !== line) {
            const raw = preview(Buffer.from(txt));
            expect(raw.rows[0]).toMatchObject({status:"OK", voucherKind:"F", voucherLetter:"A", pointOfSale:"0007",voucherNumber:"00000345",identity:x.rows[0].identity});
            expect(raw.importableTotal).toBe("10.25");
        }
        expect(r.rows[0]).toMatchObject({pointOfSale:"0007",voucherNumber:"00000345",identity:x.rows[0].identity});
    }
});
it("bloquea CRC roto, otro mes y jurisdicción no inscripta",()=>{
    for(const p of [preview(archive(line,true)),preview(archive(line),{...scope,month:10}),preview(archive("901"+line.slice(3)))])
        expect(p.fileErrors.length).toBeGreaterThan(0);
});
it("destino fiscal según inscripción",()=>{
    expect(iibbDestination(client)).toBe("F5680");
    expect(iibbDestination({...client,iibbRegistration:"CONVENIO_MULTILATERAL"})).toBe("SIFERE");
    expect(iibbDestination({...client,jurisdictions:[{jurisdictionCode:"901"}]})).toBe("ESICOL");
    expect(iibbDestination({...client,jurisdictions:[]})).toBeNull();
});
it("sugiere un solo respaldo en banco o tarjeta, nunca IVA o un importe ambiguo",()=>{
    const date=new Date("2026-11-05");
    const t={id:"t",type:"PERCEPCION IIBB",date,amount:new Prisma.Decimal(22),invoiceId:null,importSource:"ASIP_DIU",review:"REPORTED",agentCuit:agent,evidence:null};
    const m={id:"m",date,originDate:null,financialAccountId:"a",description:"IIBB PERCEP",amount:t.amount.neg(),usdAmount:null,financialAccount:{kind:"CARD",label:"Cuenta",currency:"ARS"}};
    expect(statementMatches([t],[m]).get("t")).toBe(m);
    expect(statementMatches([t],[{...m,financialAccount:{...m.financialAccount,kind:"BANK"},description:"Perc. Ingresos Brutos"}]).size).toBe(1);
    expect(statementMatches([t],[m,{...m,id:"b"}]).size).toBe(0);
    expect(statementMatches([t,{...t,id:"t2"}],[m]).size).toBe(0);
    expect(statementMatches([t],[{...m,description:"PERCEP IVA"}]).size).toBe(0);
});

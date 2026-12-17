import {it,expect} from "vitest";
import * as XLSX from "xlsx";
import {buildIibbImportPreview} from "@/lib/iibb-import/service";
import {buildTaxImportPreview} from "@/lib/tax-import/service";
import {cuitCheckDigit} from "@/lib/cuit";

const cuit = "3099999999"+cuitCheckDigit("3099999999");
const formatted = cuit.slice(0,2)+"-"+cuit.slice(2,10)+"-"+cuit.slice(10);
const client = {cuit,iibbRegistration:"LOCAL",jurisdictions:[{jurisdictionCode:"920"}]};
const period = {month:10,year:2026,client};
function excel(total=225, repeat=false) {
    const agent = [null,formatted+" AGENTE","ID=1 - 202610/1 - Secuencia: 0","1 - Retención","00000000000000000012",46301,46301,"1","901",15000,1.5,225];
    const rows = [
        [null,"Retenciones SIRTAC - Detalle de operaciones informadas | "+formatted+" | EJEMPLO | 202610"],
        [null,"Agente","DDJJ","Tipo Registro","Nro Liquidación","Fecha Liquidación","Fecha Retención","Cant. Movimientos",
            "Jur. Informada Operación","Monto Sujeto Retención","Alicuota Aplicada","Monto Retenido"],
        agent,[],...(repeat?[agent]:[]),[null,"Total",...Array(9).fill(null),total],
    ];
    const book=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(rows),"SrtPadronRetencionesJurX");
    return XLSX.write(book,{type:"buffer",bookType:"xlsx"});
}
it("SIRTAC local conserva el número y separa operación de imputación",()=>{
    const file=excel();
    const p=buildIibbImportPreview(file,period,new Map(),"p");
    expect(p.fileErrors).toEqual([]);
    expect(p.importableTotal).toBe("225.00");
    const row=p.rows[0];
    expect(row).toMatchObject({type:"SIRTAC",jurisdictionCode:"920",voucherNumber:"00000000000000000012",date:"2026-10-06"});
    expect(row.messages[0]).toContain("901");
    const existing=new Map([["920|"+row.identity,{amount:row.amount!,period:"10/2026"}]]);
    expect(buildIibbImportPreview(file,period,existing,"p").counts.DUPLICATE).toBe(1);
    const txt=new Map([["920|R|"+cuit+"|000000000000012",{amount:row.amount!,period:"10/2026"}]]);
    expect(buildIibbImportPreview(file,period,txt,"p").counts.REVIEW).toBe(1);
    expect(buildIibbImportPreview(excel(450,true),period,new Map(),"p").counts.ERROR).toBe(1);
});
it("rechaza otro CUIT, otro mes, CM sin distribución y total inconsistente",()=>{
    for(const scope of [{...period,month:11},{...period,client:{...client,cuit:"00000000000"}},
        {...period,client:{...client,iibbRegistration:"CONVENIO_MULTILATERAL"}}]){
        expect(buildIibbImportPreview(excel(),scope,new Map(),"p").fileErrors.length).toBeGreaterThan(0);
    }
    expect(buildIibbImportPreview(excel(224),period,new Map(),"p").fileErrors).toHaveLength(1);
});
it("el CSV de IVA se admite exclusivamente en percepciones de IVA",()=>{
    const file=new TextEncoder().encode("493;0;"+cuit+";;2026-10-02;1;000000000001;45.83");
    expect(buildIibbImportPreview(file,period,new Map(),"p").counts.OK).toBe(0);
    for(const kind of ["RETENTIONS","PERCEPTIONS"] as const){
        expect(buildTaxImportPreview(kind,file,period,new Map(),"p",{integerAmountsArePesos:false}).counts.OK).toBe(kind==="PERCEPTIONS"?1:0);
    }
});

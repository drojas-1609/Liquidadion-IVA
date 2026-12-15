import {it,expect} from "vitest";
import * as XLSX from "xlsx";
import {readSettlement,compareMP} from "@/lib/bank-statements/mp-settlement";
import {D} from "@/lib/decimal";
const header=["SOURCE_ID","TRANSACTION_TYPE","TRANSACTION_AMOUNT","SETTLEMENT_DATE","REAL_AMOUNT","FEE_AMOUNT","TAXES_AMOUNT"];
const row=["12345","SETTLEMENT","100.00","2026-10-01T00:00:00-04:00","98.30","-1.00","-0.70"];
function file(...data:string[][]){
    const book=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([header,...data]),"Reporte");
    return XLSX.write(book,{bookType:"xlsx",type:"buffer"});
}
const move={reference:"12345",amount:D("98.30")};
it("cruza ID y neto, conserva devolución y suma por jurisdicción",()=>{
    const refund=["12345","REFUND","-5",row[3],"-5","0","0"];
    const r=compareMP(readSettlement(file(row,refund))!,[move,{...move,amount:D(-5)},{...move,reference:null}],
        [{amount:D("0.30"),jurisdictionCode:"901"},{amount:D("0.40"),jurisdictionCode:"920"}]);
    expect(r).toMatchObject({matched:2,other:1,affected:1,difference:"0.00",net:"93.30",taxes:"0.70"});
});
it("no valida un impuesto sin fuente ni reutiliza una misma fila del PDF",()=>{
    const second=[...row];second[3]="2026-10-02T15:20:00Z";
    const report=readSettlement(file(row,second))!;
    expect(compareMP(report,[move],[])).toMatchObject({matched:1,difference:null});
    expect(compareMP(report,[move],[{amount:D(1),jurisdictionCode:"920"}]).difference).toBe("0.40");
});
it("rechaza repetidos, importes descuadrados y meses mezclados",()=>{
    expect(()=>readSettlement(file(row,row))).toThrow(/repetida/);
    expect(()=>readSettlement(file([...row.slice(0,6),"0"]))).toThrow(/neto/);
    const next=[...row];next[3]="2026-10-31T23:50:00-04:00";
    expect(()=>readSettlement(file(row,next))).toThrow(/mes/);
});

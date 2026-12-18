import {it,expect} from "vitest";
import {isIvaPerceptionsDownload} from "@/lib/tax-import/download-name";
import {buildTaxImportPreview} from "@/lib/tax-import/service";
it("detecta el CSV de percepciones y exige confirmar montos sin decimales",()=>{
    expect(isIvaPerceptionsDownload("Percepciones-impositivas-202611.csv")).toBe(true);
    expect(isIvaPerceptionsDownload("SIRTAC-202611.csv")).toBe(false);
    const file=new TextEncoder().encode("493;0;20123456786;;2026-11-02;5;0000000012345678;10.2\n602;0;20123456786;;2026-11-03;1;123456789;50");
    const run=(integerAmountsArePesos:boolean,month=11)=>buildTaxImportPreview("PERCEPTIONS",file,{month,year:2026},new Map(),"period",{integerAmountsArePesos});
    expect(run(false).counts.REVIEW).toBe(1);
    expect(run(true).counts.OK).toBe(2);
    expect(run(true,10).counts.OK).toBe(0);
});

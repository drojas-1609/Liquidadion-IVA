import {expect,it} from "vitest";
import {cuitCheckDigit} from "@/lib/cuit";
import {D} from "@/lib/decimal";
import {lotLine} from "@/lib/iibb-export/lotes";
import {parseIibbDeductions} from "@/lib/iibb-import/formats";
const row={id:"test",type:"PERCEPCION IIBB",jurisdictionCode:"901",agentCuit:"3099999999"+cuitCheckDigit("3099999999"),date:new Date("2026-10-05"),
    amount:D("42.18"),baseAmount:D(810),pointOfSale:"00005",voucherNumber:"123",voucherKind:"F",voucherLetter:"A",certificateNumber:"15",cbu:"1".repeat(22),bankExtra:"511002",invoice:null};
it("lotes CM de longitud fija, sin truncar ni perder signo",()=>{
    const p=lotLine("SIFERE","percepciones",row);
    expect(p).toHaveLength(51);
    expect(p.endsWith("000500000123FA00000042,18")).toBe(true);
    expect(lotLine("SIFERE","retenciones",row)).toHaveLength(79);
    expect(lotLine("SIFERE","percepciones",{...row,amount:D(-2),voucherKind:"C"})).toMatch(/-0000002,00$/);
    expect(()=>lotLine("SIFERE","percepciones",{...row,pointOfSale:"12345"})).toThrow();
    expect(()=>lotLine("SIFERE","retenciones",{...row,certificateNumber:null})).toThrow();
});
it.each(["percepciones","retenciones","bancarias"] as const)("e-SICOL ida y vuelta %s",kind=>{
    const line=lotLine("ESICOL",kind,row);
    const r=parseIibbDeductions(Buffer.from(line)).rows[0];
    expect(r.amount?.toFixed(2)).toBe("42.18");expect(r.status).toBe("OK");
});
it("SIRCREB conserva el banco y tipo de cuenta",()=>{
    const line=lotLine("SIFERE","bancarias",{...row,bankExtra:"CAP"});
    expect(line).toHaveLength(59);
    const r=parseIibbDeductions(Buffer.from(line)).rows[0];
    expect(r.agentCuit).toBe(row.agentCuit);expect(r.rawBankExtra).toBe("CAP");
});

import {it,expect} from "vitest";
import {balancesFromClose,compareFiling,expectedFiling} from "@/lib/filing-check";
const cm=[{code:"901",payable:"3500",favor:"0"},{code:"920",payable:"0",favor:"393550"}];
const expected=expectedFiling(false,["901","920"],cm,null)!;
const files={IIBB:"a".repeat(64)};
it("separa jurisdicciones sin compensar y convierte centavos",()=>{
    expect(expected["901 a pagar"]).toBe("35.00");
    expect(balancesFromClose(undefined,cm)).toEqual({"920 a favor":"3935.50"});
    expect(expectedFiling(false,["902"],cm,null)).toBeNull();
});
it("traslada el saldo técnico y la libre disponibilidad; sin cierre, nada",()=>{
    expect(balancesFromClose(undefined)).toEqual({});
    expect(balancesFromClose({liquidation:{iva:{freeBalanceInFavor:"12.34",technicalBalanceInFavor:"123.00"}}})).toEqual({"IVA libre":"12.34","IVA técnico a favor":"123.00"});
});
it("exige huella, todos los renglones y versión vigente",()=>{
    expect(compareFiling(expected,{expected,values:expected})).toBeNull();
    expect(compareFiling(expected,{expected,files,values:{}})).toBeNull();
    expect(compareFiling(expected,{expected:{},files,values:expected})).toBeNull();
    expect(compareFiling(expected,{expected,files,values:expected})?.differences).toEqual({});
});
it("exige justificar un centavo y prioriza DDJJ al trasladar",()=>{
    const data={expected,files,values:{...expected,"920 a favor":"3935,49"}};
    expect(compareFiling(expected,data)).toBeNull();
    const filing=compareFiling(expected,{...data,reason:"Control de ajuste documental"});
    expect(balancesFromClose({filing},cm)).toEqual({"920 a favor":"3935.49"});
});

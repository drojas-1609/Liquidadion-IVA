import {it,expect} from "vitest";
import {linkFields,validKey} from "@/lib/bank-statements/financial-link";
const base={format:"GALICIA",label:"Cuenta del estudio",accountType:"CC",currency:"ARS",chartAccountCode:"1.01.02.01",bankKey:"0000000000000000000017"};
it("valida ambos bloques y conserva ceros iniciales",()=>{
    expect(validKey("0000000000000000000000")).toBe(false);
    expect(validKey("0000000100000000000019")).toBe(false);
    expect(validKey("0000000000000000000017")).toBe(true);
    expect(validKey("0000000000000000000018")).toBe(false);
});
it("separa el identificador corto del CBU y permite CA y CC en ambas monedas",()=>{
    for(const accountType of ["CA","CC"])for(const currency of ["ARS","USD"]){
        expect(linkFields({...base,bankKey:"0000000000000000000017",accountType,currency,extractRef:"0012"})).toMatchObject({kind:"BANK",currency,accountType,accountRef:"0012"});
    }
});
it("exige CVU y tipo de billetera",()=>{
    const b={...base,format:"OTHER_WALLET",bankKey:"0000000000000000000017"};
    expect(()=>linkFields(b)).toThrow();
    expect(linkFields({...b,accountType:"WALLET"}).kind).toBe("WALLET");
    expect(()=>linkFields({...b,accountType:"WALLET",currency:"X"})).toThrow();
});

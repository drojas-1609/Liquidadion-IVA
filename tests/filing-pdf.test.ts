import {it,expect} from "vitest";
import {parseFiling} from "@/lib/filing-pdf";
const scope={tax:"IIBB",period:"202610",cuit:"20123456786",codes:["901","920"],cm:true};
const cm=["DJ mensual - CM03","CUIT: 20-12345678-6","Estado: PRESENTADA","Anticipo: 202610",
"Jurisdicción Anticipo Valores Restan Valores Suman A Favor A Favor Fisco A Pagar",
"CABA $ 2,00 $ 0,00 $ 0,00 $ 0,00 $ 2,00 $ 2,00",
"SANTA CRUZ $ 100,00 $ 1.200,05 $ 0,00 $ 1.100,05 $ 0,00 $ 0,00"];
it("CM03 conserva jurisdicciones independientes",()=>{
    expect(parseFiling(cm,scope).values).toEqual({"901 a pagar":"2.00","901 a favor":"0.00","920 a pagar":"0.00","920 a favor":"1100.05"});
});
it("rechaza anual, borrador, cliente, mes y jurisdicciones distintos",()=>{
    for(const rows of [["CM05"],cm.concat("BORRADOR"),cm.slice(0,-1)])expect(parseFiling(rows,scope).error).toBeTruthy();
    for(const patch of [{period:"202611"},{cuit:"00000000000"},{tax:"IVA"},{codes:["901"]}])
        expect(parseFiling(cm,{...scope,...patch}).error).toBeTruthy();
});
it("no convierte en cero una columna ilegible ni mezcla filas repetidas",()=>{
    for(const rows of [cm.concat(cm[5]),cm.map(s=>s.replace("1.100,05","?")),[]])expect(parseFiling(rows,scope).values).toEqual({});
});
it("F.5680 admite decimales con punto y sólo Santa Cruz",()=>{
    const local=["5680 INGRESOS BRUTOS",cm[1],"Período: 202610 Fecha de Presentación: 01/11/2026","Saldo a Favor de DGR $ 0.00","Saldo a Favor del Contribuyente $ 23.45"];
    expect(parseFiling(local,{...scope,codes:["920"],cm:false}).values["920 a favor"]).toBe("23.45");
    expect(parseFiling(local,{...scope,codes:["901"],cm:false}).error).toBeTruthy();
});
it("F.2051 distingue crédito anterior, libre y técnico",()=>{
    const rows=["F.2051",cm[1],"Período: 10/2026 Fecha de presentación: 01/11/2026",
        "Saldo técnico a favor del contribuyente del período anterior $ 500,00",
        "Saldo técnico a favor del contribuyente $ 30,01",
        "Saldo de libre disponibilidad a favor del contribuyente del período $ 10,00",
        "Saldo de impuesto a favor de ARCA $ 0,00"];
    expect(parseFiling(rows,{...scope,tax:"IVA"}).values).toEqual({"IVA libre":"10.00","IVA técnico a favor":"30.01","IVA a pagar":"0.00"});
});
it("F.2051 con encabezado en columnas y saldo técnico repetido",()=>{
    const form=["CUIT Denominación","20-12345678-6 EJEMPLO","Período Secuencia","202610 Original",
        "Fecha de Presentación Nro. de Transacción","F.2051 V. 100",
        "Saldo técnico a favor del contribuyente $ 500,00","Saldo técnico a favor del contribuyente $ 500,00",
        "Saldo de libre disponibilidad a favor del contribuyente del período $ 430,01"];
    const iva={...scope,tax:"IVA"};
    expect(parseFiling(form,iva).values).toEqual({"IVA libre":"430.01","IVA técnico a favor":"500.00","IVA a pagar":"0.00"});
    expect(parseFiling(form,scope).error).toBeTruthy();
    expect(parseFiling(form,{...iva,period:"202611"}).error).toBeTruthy();
    form[7]=form[7].replace("500","501");
    expect(parseFiling(form,iva).values).toEqual({});
});

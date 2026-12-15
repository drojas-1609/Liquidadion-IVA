import {it,expect} from "vitest";
import {completeRates,readUsdRows,extractMonth} from "@/lib/bank-statements/usd-source";

it("completa huecos sin reemplazar tasas de operación o cierre",()=>{
    const q=new Map([["2025-11-28",1200],["2025-12-02",1400]]);
    const r=completeRates("2025-12","1/12/2025;A;100\n02/12/2025;B;20;1333","1300",q);
    expect(r.text).toBe("1/12/2025\tA\t100\t1200.0000\n02/12/2025\tB\t20\t1333");
    expect(r.rate).toBe("1300");
    expect(r.notes[0]).toContain("2025-11-28");
    expect(completeRates("2025-12","","",q).rate).toBe("");
    expect(completeRates("2025-12","","",new Map([["2025-12-30",1400]]),"2025-12-30").rate).toBe("");
});
const bank=["Movimientos del 01/02/2026 al 14/04/2026","CA USD ****0001","04/04/2026 Pago -1,00 0,00","03/03/2026 Abono 1,00 1,00","02/02/2026 Abono 5,00 5,00","02/02/2026 Pago -5,00 0,00","Banco Hipotecario"];
it("enlaza saldos aun con cambio de orden y bloquea cierres parciales",()=>{
    const src=readUsdRows(bank);
    expect(extractMonth(src,"2026-02").usdOpening).toBe("0.00");
    expect(extractMonth(src,"2026-03").usdClosing).toBe("1.00");
    expect(()=>extractMonth(src,"2026-04")).toThrow(/completo/);
    expect(()=>readUsdRows(bank.map(x=>x.replace("-5,00","-6,00")))).toThrow();
});
it("controla totales e identificadores de tenencias",()=>{
    const mp=["RESUMEN DE TENENCIAS EN DÓLARES","Del 1 de enero al 31 de diciembre de 2025","mercadopago.com","Saldo inicial: US$ 0,00 Saldo final: US$ 3,00","Entradas: US$ 4,00","Salidas: US$ -1,00","01-01-2025 Cobro 1234 US$ 4,00 US$ 4,00","02-01-2025 Pago 1235 US$ -1,00 US$ 3,00"];
    expect(extractMonth(readUsdRows(mp),"2025-01").text).toContain("1235");
    expect(()=>readUsdRows(mp.slice(0,-1))).toThrow();
});

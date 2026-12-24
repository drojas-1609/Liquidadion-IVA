import {it,expect} from "vitest";
import {jpegInPdf} from "@/app/_components/receipt-image";
import {paymentFields} from "@/lib/accounting/payment-pdf";
it("distingue fecha de pago de vencimiento y lee VEP e importe argentino",()=>{
    expect(paymentFields("Vencimiento 02/11/2026 Fecha de pago: 03/11/2026 VEP Nº 10303040 CUIT Contribuyente 20-00000000-1 Importe total $ 1.200,50")).toEqual({
        date:"2026-11-03",reference:"10303040",cuit:"20000000001",amount:"1200.50",capital:"",interest:"",idcb:"",rejected:false
    });
});
it("no convierte un VEP pendiente en un pago",()=>{
    expect(paymentFields("VEP pendiente de pago").rejected).toBe(true);
    expect(paymentFields("Vencimiento 10/11/2026").date).toBe("");
});
it("lee una fecha escrita, los intereses y un único importe sin rótulo",()=>{
    expect(paymentFields("Pagaste $ 1.310,75 Vence el 21 de diciembre de 2026 Martes, 22 de diciembre de 2026 a las 10:15 Intereses resarcitorios: $ 10,75 Operación N° 987654321")).toMatchObject({
        date:"2026-12-22",amount:"1310.75",interest:"10.75",reference:"987654321"
    });
    expect(paymentFields("$ 100,00 y $ 200,00").amount).toBe("");
});
it("toma la foto de un PDF escaneado",()=>{
    const latin=(t:string)=>Uint8Array.from(t,c=>c.charCodeAt(0));
    expect(jpegInPdf(latin("%PDF-1.7 stream\n\xff\xd8\xff\xe0foto\nendstream resto"))).toEqual(latin("\xff\xd8\xff\xe0foto\n"));
    expect(jpegInPdf(latin("%PDF-1.7 texto"))).toBeNull();
});
it("separa impuesto, intereses e impuesto a los débitos del VEP pagado con billetera",()=>{
    const text=`Comprobante de pago 5 /marzo/2026 a las 16:00. $ 1.016.060 ARCA - VEP Tu Factura $ 1.010.000,00 Impuesto sobre los $ 6.060,00
Créditos y Débitos N.* de operación de Mercado Pago 100000000001 Número de transacción ABCD1234EFSO Número de VEP 1000000009 Vencimiento 04/mar/2026
NRO. DE VEP: 1000000009 PERIODO: 02/2026 IMPUESTOS: 5680 - SANTA CRUZ - IB - $ 1.000.000,00 5681 - SANTA CRUZ - IB INTERESES - $ 10.000,00
CONCEPTO: 19 - OBLIGACION MENSUAL/ANUAL FECHA DE PAGO: 05/03/2026`;
    expect(paymentFields(text)).toMatchObject({date:"2026-03-05",reference:"1000000009",capital:"1000000.00",interest:"10000.00",idcb:"6060.00"});
    expect(paymentFields("IMPUESTOS: 30 - IVA - $ 2.500,10 FECHA DE PAGO: 05/03/2026")).toMatchObject({capital:"2500.10",interest:""});
});
it("tolera los errores típicos al leer una foto y no confunde intereses con capital",()=>{
    const read=(ib:string,capital:string,ibInt:string,idcb:string)=>paymentFields(`Tu Factura $1.010.000,00 Impuesto sobre los ${idcb} Créditos y Débitos IMPUESTOS: 5680 - SANTA CRUZ - ${ib} - $ ${capital} 5681 - SANTA CRUZ - ${ibInt} - $ 10.000,00 CONCEPTO: 19 - OBLIGACION MENSUAL/ANUAL`);
    const cases:[string,string,string,string][]=[["1B","1.000.000,00","IB INTERESES","$ 6.060,00"],["IB","1.000,000,00","IBINTERESES","$6,060,00"],["18","1,000.000.00","1B INTERESES","S 6.060,00"]];
    for(const args of cases)
        expect(read(...args),args.join("|")).toMatchObject({capital:"1000000.00",interest:"10000.00",idcb:"6060.00",amount:"1010000.00"});
    // Si se pierde el renglón del impuesto, queda el total para calcularlo.
    expect(read("??","ilegible","IB INTERESES","")).toMatchObject({capital:"",interest:"10000.00",amount:"1010000.00"});
});

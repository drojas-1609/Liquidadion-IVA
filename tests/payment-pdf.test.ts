import {it,expect} from "vitest";
import {jpegInPdf} from "@/app/_components/receipt-image";
import {paymentFields} from "@/lib/accounting/payment-pdf";
it("distingue fecha de pago de vencimiento y lee VEP e importe argentino",()=>{
    expect(paymentFields("Vencimiento 02/11/2026 Fecha de pago: 03/11/2026 VEP Nº 10303040 CUIT Contribuyente 20-00000000-1 Importe total $ 1.200,50")).toEqual({
        date:"2026-11-03",reference:"10303040",cuit:"20000000001",amount:"1200.50",interest:"",rejected:false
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

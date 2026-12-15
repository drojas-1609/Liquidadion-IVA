import {it,expect} from "vitest";
import {paymentFields} from "@/lib/accounting/payment-pdf";
it("distingue fecha de pago de vencimiento y lee VEP e importe argentino",()=>{
    expect(paymentFields("Vencimiento 02/11/2026 Fecha de pago: 03/11/2026 VEP Nº 10303040 CUIT Contribuyente 20-00000000-1 Importe total $ 1.200,50")).toEqual({
        date:"2026-11-03",reference:"10303040",cuit:"20000000001",amount:"1200.50",rejected:false
    });
});
it("no convierte un VEP pendiente en un pago",()=>{
    expect(paymentFields("VEP pendiente de pago").rejected).toBe(true);
    expect(paymentFields("Vencimiento 10/11/2026").date).toBe("");
});

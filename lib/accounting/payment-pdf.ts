export function paymentFields(text:string){
    const t=text.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase().replace(/\s+/g," ");
    const date=t.match(/FECHA (?:DE (?:LA )?)?(?:PAGO|OPERACION|DEBITO|TRANSACCION)\s*:?\s*(\d{2})[/-](\d{2})[/-](\d{4})/);
    const money=t.match(/(?:IMPORTE (?:TOTAL|PAGADO)|MONTO (?:TOTAL|PAGADO)|TOTAL PAGADO|IMPORTE|TOTAL)\s*:?\s*(?:ARS|\$)?\s*(\d[\d.]*,\d{2}|\d+\.\d{2})(?!\d)/)?.[1]??"";
    const reference=t.match(/(?:VEP|TRANSACCION|OPERACION)\s*(?:N(?:RO|UMERO|º|°)?\.?)?\s*[:#-]?\s*([A-Z0-9-]*\d{4,}[A-Z0-9-]*)\b(?!\/)/)?.[1]??"";
    const cuit=t.match(/CUIT (?:DEL )?CONTRIBUYENTE\s*:?\s*(\d{2}-?\d{8}-?\d)/)?.[1]?.replace(/-/g,"");
    return {date:date?date[3]+"-"+date[2]+"-"+date[1]:"",reference,cuit,
        amount:money.includes(",")?money.replace(/\./g,"").replace(",","."):money,
        rejected:/\b(RECHAZAD[AO]|IMPAGO|NO PAGADO|ANULADO|PENDIENTE DE PAGO|VEP PENDIENTE)\b/.test(t)};
}

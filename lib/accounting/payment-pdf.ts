import { PDFDocument } from "pdf-lib";
import { ValidationError } from "../auth/errors";

export const MAX_RECEIPT = 3_000_000;

/** PDF tal como llegó, o una foto JPG pasada a PDF para que siga el mismo camino que un comprobante en PDF. */
export async function asPdf(data: Uint8Array): Promise<Uint8Array> {
    if (data.length <= MAX_RECEIPT) try {
        if (new TextDecoder("latin1").decode(data.slice(0, 5)) === "%PDF-") {
            const pages = (await PDFDocument.load(data, { ignoreEncryption: true })).getPageCount();
            if (pages >= 1 && pages <= 20) return data;
        } else if (data[0] === 0xff && data[1] === 0xd8) {
            const doc = await PDFDocument.create(), image = await doc.embedJpg(data);
            // Fecha fija: la misma foto da el mismo archivo y no se guarda dos veces.
            doc.setCreationDate(new Date(0)); doc.setModificationDate(new Date(0));
            doc.addPage([image.width, image.height]).drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
            const pdf = await doc.save();
            if (pdf.length <= MAX_RECEIPT) return pdf;
        }
    } catch { /* No es un archivo legible. */ }
    throw new ValidationError("Elegí un PDF o una foto, de hasta 3 MB.", "file");
}

export function paymentFields(text:string){
    const t=text.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase().replace(/\s+/g," ");
    const numeric=t.match(/FECHA (?:DE (?:LA )?)?(?:PAGO|OPERACION|DEBITO|TRANSACCION)\s*:?\s*(\d{2})[/-](\d{2})[/-](\d{4})/);
    // «22 de diciembre de 2026»: billeteras y bancos escriben así la fecha de la operación.
    const written=[...t.matchAll(/\b(\d{1,2}) (?:DE )?(ENE|FEB|MAR|ABR|MAY|JUN|JUL|AGO|SEP|SET|OCT|NOV|DIC)[A-Z]*\.?,? (?:DE |DEL )?(20\d{2})\b/g)].find(m=>!/VENC\w*\.?(?: EL| DEL?)?:? *$/.test(t.slice(0,m.index)));
    const month=written?("ENEFEBMARABRMAYJUNJULAGOSEPOCTNOVDIC".indexOf(written[2].replace("SET","SEP"))/3+1):0;
    const date=numeric??(written&&[written[0],written[1].padStart(2,"0"),String(month).padStart(2,"0"),written[3]]);
    // Al leer una foto, el punto y la coma se confunden: los dos últimos dígitos son siempre los centavos.
    const A=String.raw`(\d{1,3}(?:[.,]\d{3})*[.,]\d{2}|\d+[.,]\d{2})(?!\d)`;
    const plain=(raw:string)=>raw&&raw.replace(/\D/g,"").replace(/(\d{2})$/,".$1");
    const money=t.match(new RegExp(String.raw`(?:IMPORTE (?:TOTAL|PAGADO)|MONTO (?:TOTAL|PAGADO)|TOTAL PAGADO|TU FACTURA|PAGASTE|IMPORTE|TOTAL)\s*:?\s*(?:ARS|\$)?\s*`+A))?.[1]
        // Sin rótulo: sólo si hay un único importe con signo pesos.
        ??[...new Set([...t.matchAll(new RegExp(String.raw`\$\s*`+A,"g"))].map(m=>m[1]))].filter((_,__,all)=>all.length===1)[0]??"";
    const reference=t.match(/N(?:RO|UMERO|º|°)?\.? (?:DE )?VEP\s*[:#-]?\s*(\d{6,})\b/)?.[1]??t.match(/(?:VEP|TRANSACCION|OPERACION)\s*(?:N(?:RO|UMERO|º|°)?\.?)?\s*[:#-]?\s*([A-Z0-9-]*\d{4,}[A-Z0-9-]*)\b(?!\/)/)?.[1]??"";
    const cuit=t.match(/CUIT (?:DEL )?CONTRIBUYENTE\s*:?\s*(\d{2}-?\d{8}-?\d)/)?.[1]?.replace(/-/g,"");
    const interest=t.match(new RegExp(String.raw`INTERES(?:ES)?(?: RESARCITORIOS?)?\s*:?\s*(?:ARS|\$)?\s*`+A))?.[1]??"";
    // Detalle del VEP: «5680 - SANTA CRUZ - IB - $ 1.000,00» y «5681 - … INTERESES - $ 10,00» («IB» puede leerse «1B»).
    const detail=[...t.matchAll(new RegExp(String.raw`\b\d{2,5} ?- ?([A-Z][A-Z0-9 .\/-]{1,60}?) ?-? ?\$ ?`+A,"g"))];
    const add=(rows:RegExpMatchArray[])=>rows.length?(rows.reduce((n,m)=>n+Math.round(Number(plain(m[2]))*100),0)/100).toFixed(2):"";
    const surcharge=(m:RegExpMatchArray)=>/INTERES|MULTA|RECARGO/.test(m[1]);
    const capital=add(detail.filter(m=>!surcharge(m)));
    const idcb=t.match(new RegExp(String.raw`IMPUESTO SOBRE LOS [^0-9]{0,40}(?:\d )?`+A))?.[1]??"";
    return {capital,idcb:plain(idcb),interest:add(detail.filter(surcharge))||plain(interest),date:date?date[3]+"-"+date[2]+"-"+date[1]:"",reference,cuit,
        amount:plain(money),
        rejected:/\b(RECHAZAD[AO]|IMPAGO|NO PAGADO|ANULADO|PENDIENTE DE PAGO|VEP PENDIENTE)\b/.test(t)};
}

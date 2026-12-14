import { D, sum, ZERO } from "../decimal";
import { ValidationError } from "../auth/errors";
import { pdfRows } from "../bank-statements/pdf-rows";

const concepts = {
    "301": "Aportes de seguridad social", "302": "Aportes de obra social",
    "351": "Contribuciones de seguridad social", "352": "Contribuciones de obra social",
    "312": "ART", "028": "Seguro colectivo de vida", "360": "RENATRE",
    "270": "Vales alimentarios", "935": "Sepelio UATRE",
};

function fail(message: string): never { throw new ValidationError(message, "pdf"); }

export function parseF931(text: string) {
    const raw = text.replace(/\s+/g, " ");
    const parts = raw.split(/VIII\s*-\s*MONTOS QUE SE INGRESAN/i);
    const cuit = /C\.U\.I\.T\.\s*(\d{2}-?\d{8}-?\d)/i.exec(raw)?.[1].replace(/-/g,"");
    const header = /Mes - Año Orig\. \(0\) - Rect\. \(1\/9\): (\d) (\d{2}\/\d{4})/.exec(raw);
    if (parts.length !== 2 || !cuit || !header || !/\b931\b/.test(parts[0]))
        fail("Usá el PDF original con texto del F.931 de Declaración en línea.");
    function value(section: string, label: RegExp) {
        const matches = [...section.matchAll(new RegExp(label.source + /\s*((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?=\s|$)/.source,"gi"))];
        if (matches.length !== 1) fail("Faltan importes o hay campos repetidos. Revisá el F.931 antes de cargarlo.");
        return D(matches[0][1].replace(/\./g,"").replace(",","."));
    }
    const base10 = value(parts[0], /Suma de Rem\. 10:/);
    const deduction = value(parts[0], /Detracción art\. 23 Ley 27\.541/);
    const section = parts[1].split(/Forma de Pago/i)[0];
    const blocks = section.split(/(?=\b\d{3} - )/).map(s=>s.trim()).filter(Boolean);
    const lines = Object.entries(concepts).map(([code, label]) => {
        const block = blocks.filter(s=>s.startsWith(code+" - "));
        if (block.length !== 1) fail("Revisá el código " + code + " del apartado VIII.");
        const amount = value(block[0], /^\d{3} - [^\d,\-]+?/);
        return { code, label, amount, employee: code === "301" || code === "302" };
    });
    if (blocks.length !== lines.length) fail("Hay otros conceptos en el apartado VIII. Revisalos manualmente.");
    for (const [code, re] of [
        ["301", /a3 -\s*Aportes S\.S\. a pagar/], ["302", /a3 -\s*Aportes O\.S\. a pagar/],
        ["351", /Subtotal contribuciones S\.S\./], ["352", /Subtotal contribuciones O\.S\./],
        ["312", /L\.R\.T\. total a pagar/], ["028", /S\.C\.V\.O\. a Pagar:/],
    ] as const) {
        if (!value(parts[0],re).eq(lines.find(l=>l.code===code)!.amount))
            fail("El código " + code + " tiene compensaciones o diferencias. Requiere revisión manual.");
    }
    if (lines.some(l=>["270","935"].includes(l.code) && !l.amount.isZero()))
        fail("Revisá manualmente los vales o el seguro de sepelio antes de imputarlos.");
    const employer = sum(lines.filter(l=>!l.employee).map(l=>l.amount));
    const total = sum(lines.map(l=>l.amount));
    if (total.isZero()) fail("No hay saldos a ingresar en este formulario.");
    const adjusted = deduction.gt(0) ? base10.minus(10000) : base10;
    return { cuit, period: header[2], revision: header[1], base10, deduction,
        base: adjusted.lt(0) ? ZERO : adjusted, employer, total, lines };
}

export async function readF931(pdf: unknown) {
    if (typeof pdf !== "string" || pdf.length > 5500000 || !pdf.startsWith("JVBER"))
        fail("Seleccioná un PDF F.931 de hasta 4 MB.");
    const rows = await pdfRows(Uint8Array.from(Buffer.from(pdf,"base64"))).catch(()=>fail("No se pudo leer el PDF del F.931."));
    return parseF931(rows.map(row=>row.text).join(" "));
}

const SMALL = "cero uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve veinte veintiuno veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete veintiocho veintinueve".split(" ");
const TENS = ["", "", "", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"];
const HUNDREDS = ["", "ciento", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos", "setecientos", "ochocientos", "novecientos"];

function under1000(n: number): string {
    if (n === 100) return "cien";
    const rest = n % 100, tail = rest < 30 ? SMALL[rest] : TENS[Math.floor(rest / 10)] + (rest % 10 ? ` y ${SMALL[rest % 10]}` : "");
    return n < 100 ? tail : HUNDREDS[Math.floor(n / 100)] + (rest ? ` ${tail}` : "");
}
/** «uno» se acorta delante de mil, millones y billones. */
const short = (s: string) => s.replace(/veintiuno$/, "veintiún").replace(/uno$/, "un");
function under1e6(n: number): string {
    const thousands = Math.floor(n / 1000), rest = n % 1000;
    return [thousands === 1 ? "mil" : thousands ? `${short(under1000(thousands))} mil` : "", rest || !n ? under1000(rest) : ""].filter(Boolean).join(" ");
}

/** Importe en letras: "1210.50" → "mil doscientos diez con 50/100". */
export function amountInWords(fixed: string): string {
    const m = /^(\d{1,13})\.(\d{2})$/.exec(fixed);
    if (!m) throw new Error("Importe fuera de rango.");
    const n = Number(m[1]), trillions = Math.floor(n / 1e12), millions = Math.floor((n % 1e12) / 1e6), rest = n % 1e6;
    const group = (q: number, one: string, many: string) => (q === 1 ? `un ${one}` : q ? `${short(under1e6(q))} ${many}` : "");
    return `${[group(trillions, "billón", "billones"), group(millions, "millón", "millones"), rest || !n ? under1e6(rest) : ""].filter(Boolean).join(" ")} con ${m[2]}/100`;
}

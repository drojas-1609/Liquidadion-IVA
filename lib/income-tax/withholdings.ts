/** Lectura de «Mis Retenciones» de ARCA para Ganancias (Excel y «Exportar a Texto»). Sin servidor: también la usa la pantalla. */

/** Impuestos que se computan en la declaración. El resto del archivo (IVA, seguridad social) se deja afuera. */
export const WITHHOLDING_TAX: Readonly<Record<number, string>> = { 217: "Ganancias", 787: "Sueldos y jubilaciones" };
export interface Withholding {
    tax: number; regime: string; regimeName: string; agent: string; name: string; date: string; certificate: string; voucher: string;
    kind: "WITHHOLDING" | "PERCEPTION";
    /** Con signo: las notas de crédito restan. */
    amount: string;
}
export const MAX_WITHHOLDINGS = 3000;
export const withholdingKey = (w: Withholding) => [w.tax, w.kind, w.regime, w.agent, w.date, w.certificate, w.voucher, w.amount].join("|");
/** Total por tipo, en pesos. Se suma en centavos: también corre en la pantalla. */
export const withholdingTotal = (rows: readonly Withholding[], kind: Withholding["kind"]) => (rows.filter((w) => w.kind === kind).reduce((s, w) => s + Math.round(Number(w.amount) * 100), 0) / 100).toFixed(2);

const HEADER = [/^cuit agente/, /^denominaci/, /^impuesto$/, /^descripci.* impuesto$/, /^r.*gimen$/, /^descripci.* r.*gimen$/, /^fec.* ret/, /certificado$/, /^desc.* operaci/, /^imp.* ret/, /comprobante$/];
const AMOUNT = /^-?\d{1,13}\.\d{2}$/, DATE = /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const text = (v: unknown) => String(v ?? "").trim();

function amountOf(v: unknown): string | null {
    if (typeof v === "number") return Number.isFinite(v) ? v.toFixed(2) : null;
    const t = text(v), plain = /^-?\d+(\.\d{1,2})?$/.test(t) ? t : /^-?(\d+|\d{1,3}(\.\d{3})+),\d{1,2}$/.test(t) ? t.replaceAll(".", "").replace(",", ".") : null;
    return plain === null ? null : Number(plain).toFixed(2);
}
function dateOf(v: unknown): string | null {
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    const d = text(v).replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1");
    return DATE.test(d) ? d : null;
}

export interface WithholdingsFile { error?: string; rows: Withholding[]; otherTax: number; outside: number; repeated: number; /** Filas que no se pudieron leer. */ invalid: number[] }

/** table: filas del archivo, con su encabezado. from y to: el período de la declaración. loaded: lo ya importado, para no repetirlo. */
export function readWithholdings(table: readonly (readonly unknown[])[], from: string, to: string, loaded: readonly Withholding[] = []): WithholdingsFile {
    const out: WithholdingsFile = { rows: [], otherTax: 0, outside: 0, repeated: 0, invalid: [] };
    const header = (table[0] ?? []).map((h) => text(h).toLowerCase());
    if (!HEADER.every((h, i) => h.test(header[i] ?? ""))) return { ...out, error: "No es un archivo de «Mis Retenciones»: exportá la consulta a Excel o a texto y elegí ese archivo." };
    let end = table.length;
    while (end > 1 && table[end - 1].every((v) => text(v) === "")) end--;
    const seen = new Set(loaded.map(withholdingKey));
    table.slice(1, end).forEach((f, i) => {
        const line = i + 2;
        // Una línea vacía puede ser un movimiento que ARCA omitió en la descarga: se informa.
        if (f.every((v) => text(v) === "")) { out.invalid.push(line); return; }
        const tax = Number(text(f[2]));
        if (!Object.hasOwn(WITHHOLDING_TAX, tax)) { if (Number.isInteger(tax) && tax > 0) out.otherTax++; else out.invalid.push(line); return; }
        const operation = text(f[8]).toUpperCase(), amount = amountOf(f[9]), date = dateOf(f[6]), agent = text(f[0]).replaceAll("-", "");
        const kind = operation.startsWith("RETENCI") ? "WITHHOLDING" as const : operation.startsWith("PERCEPCI") ? "PERCEPTION" as const : null;
        if (!kind || !amount || !date || !/^\d{11}$/.test(agent)) { out.invalid.push(line); return; }
        if (date < from || date > to) { out.outside++; return; }
        const row: Withholding = { tax, regime: text(f[4]).slice(0, 10), regimeName: text(f[5]).slice(0, 120), agent, name: text(f[1]).slice(0, 120), date, certificate: text(f[7]).slice(0, 40), voucher: text(f[10]).slice(0, 40), kind, amount };
        const key = withholdingKey(row);
        if (seen.has(key)) { out.repeated++; return; }
        seen.add(key); out.rows.push(row);
    });
    return out;
}

export function isWithholdings(v: unknown): v is Withholding[] {
    return Array.isArray(v) && v.length <= MAX_WITHHOLDINGS && v.every((w: Record<string, unknown>) => typeof w === "object" && w !== null && Object.hasOwn(WITHHOLDING_TAX, Number(w.tax)) && (w.kind === "WITHHOLDING" || w.kind === "PERCEPTION")
        && typeof w.amount === "string" && AMOUNT.test(w.amount) && typeof w.date === "string" && DATE.test(w.date) && typeof w.agent === "string" && /^\d{11}$/.test(w.agent)
        && (["regime", "regimeName", "name", "certificate", "voucher"] as const).every((k) => typeof w[k] === "string" && (w[k] as string).length <= 120));
}
export const cleanWithholdings = (rows: readonly Withholding[]): Withholding[] => rows.map(({ tax, regime, regimeName, agent, name, date, certificate, voucher, kind, amount }) => ({ tax, regime, regimeName, agent, name, date, certificate, voucher, kind, amount }));

/** Pagos a cuenta según los libros. from y to: cuándo se pagan los anticipos de esta declaración. */
export interface CreditBooks { withholding: string; perception: string; advance: string; /** Percepciones nacionales sin impuesto identificado. */ national: string; /** Impuesto a los débitos y créditos con el que se pagó una parte de los anticipos. */ bankTaxUsed: string; from: string; to: string }
export type AutoCreditKey = "WITHHOLDING" | "PERCEPTION" | "ADVANCE";
export type AutoCredits = Partial<Record<AutoCreditKey, { amount: string; source: string }>>;

/** Retenciones y percepciones: las de ARCA; si no se importaron, las de los libros. Anticipos: los libros. */
export function autoCredits(rows: readonly Withholding[], books: CreditBooks | null): AutoCredits {
    const out: AutoCredits = {}, day = (d: string) => d.split("-").reverse().join("/");
    const put = (k: AutoCreditKey, amount: string, source: string) => { if (Number(amount) > 0) out[k] = { amount, source }; };
    for (const [k, booked] of [["WITHHOLDING", books?.withholding], ["PERCEPTION", books?.perception]] as const) {
        if (rows.some((w) => w.kind === k)) put(k, withholdingTotal(rows, k), "«Mis Retenciones»");
        else put(k, booked ?? "0", "la contabilidad");
    }
    if (books) put("ADVANCE", books.advance, `la contabilidad, pagos del ${day(books.from)} al ${day(books.to)}`);
    return out;
}

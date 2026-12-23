import "server-only";

/**
 * Código QR del comprobante (especificación de ARCA, versión 1). Siempre el mismo formato: versión 15 (77 × 77),
 * corrección M, modo byte y máscara 0. Alcanza para 412 caracteres; los datos de ARCA ocupan unos 350.
 */
const SIZE = 77, DATA = 415, EC = 24, MAX = 412;
// ISO/IEC 18004, 15-M: 5 bloques de 41 y 5 de 42 palabras de datos.
const BLOCKS = [41, 41, 41, 41, 41, 42, 42, 42, 42, 42];
const ALIGN = [6, 26, 48, 70];
const FORMAT = 0b101010000010010, VERSION = 0x0f928;

const EXP: number[] = [], LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x = x & 128 ? (x << 1) ^ 0x11d : x << 1; }
const mul = (a: number, b: number) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);
const GENERATOR = Array.from({ length: EC }, (_, i) => EXP[i]).reduce<number[]>((g, root) => [...g, 0].map((c, i) => c ^ (i ? mul(g[i - 1], root) : 0)), [1]);

function errorCorrection(data: number[]): number[] {
    const rest = [...data, ...new Array<number>(EC).fill(0)];
    for (let i = 0; i < data.length; i++) { const lead = rest[i]; GENERATOR.forEach((g, j) => { rest[i + j] ^= mul(g, lead); }); }
    return rest.slice(data.length);
}

/** Matriz de módulos: true = negro. */
export function qrMatrix(text: string): boolean[][] {
    const bytes = [...Buffer.from(text, "utf8")];
    if (bytes.length > MAX) throw new Error("El texto no entra en el código QR.");
    const bits = `0100${bytes.length.toString(2).padStart(16, "0")}${bytes.map((b) => b.toString(2).padStart(8, "0")).join("")}0000`;
    const words = bits.match(/.{8}/g)!.map((b) => parseInt(b, 2));
    for (let i = 0; words.length < DATA; i++) words.push(i % 2 ? 0x11 : 0xec);

    let at = 0;
    const data = BLOCKS.map((n) => words.slice(at, (at += n)));
    const ec = data.map(errorCorrection);
    const stream = [data, ec].flatMap((set) => Array.from({ length: 42 }, (_, i) => set.map((b) => b[i])).flat()).filter((w) => w !== undefined);

    const grid: (boolean | undefined)[][] = Array.from({ length: SIZE }, () => new Array(SIZE).fill(undefined));
    const put = (r: number, c: number, on: boolean) => { if (r >= 0 && c >= 0 && r < SIZE && c < SIZE) grid[r][c] = on; };
    for (const [r0, c0] of [[0, 0], [0, SIZE - 7], [SIZE - 7, 0]])
        for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) { const d = Math.max(Math.abs(r - 3), Math.abs(c - 3)); put(r0 + r, c0 + c, d !== 2 && d !== 4); }
    for (const r0 of ALIGN) for (const c0 of ALIGN) {
        if (grid[r0][c0] !== undefined) continue;
        for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) put(r0 + r, c0 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
    }
    for (let i = 8; i < SIZE - 8; i++) { grid[6][i] = i % 2 === 0; grid[i][6] = i % 2 === 0; }
    grid[SIZE - 8][8] = true;
    for (let i = 0; i < 15; i++) {
        const on = ((FORMAT >> i) & 1) === 1;
        put(i < 6 ? i : i < 8 ? i + 1 : SIZE - 15 + i, 8, on);
        put(8, i < 8 ? SIZE - 1 - i : i < 9 ? 7 : 14 - i, on);
    }
    for (let i = 0; i < 18; i++) { const on = ((VERSION >> i) & 1) === 1, a = Math.floor(i / 3), b = SIZE - 11 + (i % 3); put(a, b, on); put(b, a, on); }

    let k = 0;
    for (let right = SIZE - 1, up = true; right > 0; right -= 2, up = !up) {
        if (right === 6) right--;
        for (let i = 0; i < SIZE; i++) for (const c of [right, right - 1]) {
            const r = up ? SIZE - 1 - i : i;
            if (grid[r][c] !== undefined) continue;
            const bit = k < stream.length * 8 && ((stream[k >> 3] >> (7 - (k & 7))) & 1) === 1;
            grid[r][c] = bit !== ((r + c) % 2 === 0);
            k++;
        }
    }
    return grid as boolean[][];
}

export interface QrData { date: string; cuit: string; point: number; code: number; number: number; total: string; currency: string; rate: string; docType: number | null; doc: string; cae: string }

export function qrUrl(d: QrData): string {
    const json = JSON.stringify({
        ver: 1, fecha: d.date, cuit: Number(d.cuit), ptoVta: d.point, tipoCmp: d.code, nroCmp: d.number, importe: Number(d.total), moneda: d.currency, ctz: Number(d.rate),
        ...(d.docType === null ? {} : { tipoDocRec: d.docType, nroDocRec: Number(d.doc) }), tipoCodAut: "E", codAut: Number(d.cae),
    });
    return `https://www.arca.gob.ar/fe/qr/?p=${Buffer.from(json).toString("base64")}`;
}

/** Bienes y deudas de la persona, a su valor de compra (RG DGI 2527). */
export const ASSET_KINDS = {
    CASH: "Dinero en efectivo",
    BANK: "Cuentas bancarias y billeteras",
    INVESTMENT: "Plazos fijos, títulos y fondos",
    SHARES: "Acciones y cuotas de sociedades",
    BUSINESS: "Su empresa: mercadería, créditos y otros",
    VEHICLE: "Rodados",
    PROPERTY: "Inmuebles",
    CREDIT: "Créditos y saldos a favor",
    OTHER_ASSET: "Otros bienes",
    FOREIGN_ASSET: "Bienes en el exterior",
} as const;
export const DEBT_KINDS = { DEBT: "Deuda en el país", FOREIGN_DEBT: "Deuda en el exterior" } as const;
export const WEALTH_KINDS = { ...ASSET_KINDS, ...DEBT_KINDS } as const;
export type WealthKind = keyof typeof WEALTH_KINDS;
export const isDebt = (k: WealthKind) => Object.hasOwn(DEBT_KINDS, k);
/** opening y closing vacíos: falta el dato. Cero se carga como 0. */
export interface WealthItem { kind: WealthKind; name: string; opening: string; closing: string }

export const CONCEPTS = {
    INHERITANCE: { label: "Justifica · Herencia, legado o donación recibida", justifies: true },
    UPDATED_COST: { label: "Justifica · Costo de ventas que supera el valor de compra", justifies: true },
    OTHER_IN: { label: "Justifica · Otro", justifies: true },
    OTHER_OUT: { label: "No justifica · Ganancia que no entró en dinero, u otro", justifies: false },
} as const;
export interface WealthConcept { kind: keyof typeof CONCEPTS; amount: string; note: string }
export interface YearWealth { items: WealthItem[]; concepts: WealthConcept[] }
export const EMPTY_WEALTH: YearWealth = { items: [], concepts: [] };

export const mapWealth = (w: YearWealth, balance: (v: string) => string, amount: (v: string) => string): YearWealth => ({
    items: w.items.map((i) => ({ ...i, opening: balance(i.opening), closing: balance(i.closing) })),
    concepts: w.concepts.map((c) => ({ ...c, amount: amount(c.amount) })),
});
/** El cierre de un año es el inicio del siguiente; lo que ya no está, no pasa. */
export const carryWealth = (w: YearWealth): YearWealth => ({ items: w.items.filter((i) => i.closing === "" || Number(i.closing) !== 0).map((i) => ({ ...i, opening: i.closing, closing: "" })), concepts: [] });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const AMOUNT = /^\d{1,16}(\.\d{1,2})?$/;
export function parseWealth(v: unknown): { ok: true; value: YearWealth } | { ok: false; error: string } {
    const bad = (error: string) => ({ ok: false as const, error });
    if (!isObject(v) || !Array.isArray(v.items) || v.items.length > 300 || !Array.isArray(v.concepts) || v.concepts.length > 100) return bad("Revisá los datos del patrimonio.");
    const items: WealthItem[] = [], concepts: WealthConcept[] = [], balance = (x: unknown): x is string => typeof x === "string" && (x === "" || AMOUNT.test(x));
    for (const i of v.items as unknown[]) {
        if (!isObject(i) || typeof i.kind !== "string" || !Object.hasOwn(WEALTH_KINDS, i.kind) || !balance(i.opening) || !balance(i.closing)) return bad("Cada bien o deuda lleva tipo y valores válidos al inicio y al cierre.");
        if (typeof i.name !== "string" || i.name.length > 300) return bad("El detalle del bien o la deuda admite hasta 300 caracteres.");
        items.push({ kind: i.kind as WealthKind, name: i.name.trim(), opening: i.opening, closing: i.closing });
    }
    for (const c of v.concepts as unknown[]) {
        if (!isObject(c) || typeof c.kind !== "string" || !Object.hasOwn(CONCEPTS, c.kind) || typeof c.amount !== "string" || !AMOUNT.test(c.amount) || Number(c.amount) === 0 || typeof c.note !== "string" || c.note.length > 300) return bad("Cada concepto que justifica o no el patrimonio lleva un importe mayor que cero.");
        concepts.push({ kind: c.kind as WealthConcept["kind"], amount: c.amount, note: c.note.trim() });
    }
    return { ok: true, value: { items, concepts } };
}

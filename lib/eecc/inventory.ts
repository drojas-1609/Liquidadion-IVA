/**
 * Bienes de cambio (Anexo III) — etapa EECC E3b.
 * Lógica pura: valuación del recuento al cierre, asiento de existencia final
 * contra el costo (CMV por diferencia), control contra el mayor y lectura de la
 * planilla de inventario del cliente.
 *
 * Criterios (decisión del estudio, 12/12/2026):
 *  · Existencia final = Σ cantidad × costo unitario de la última compra antes
 *    del cierre (aproximación al costo de reposición), redondeada al centavo por
 *    artículo. Cantidades y costos unitarios con hasta 4 decimales.
 *  · Asiento al cierre, en el libro histórico: cada cuenta de bienes de cambio se
 *    lleva al valor del recuento contra la cuenta del costo de las mercaderías
 *    vendidas (CMV = existencia inicial + compras − existencia final).
 *  · Ajuste por inflación: las existencias quedan medidas a un valor corriente
 *    del cierre y no se reexpresan (RT 54 ¶187); la diferencia de reexpresión de
 *    la cuenta se traslada al CMV (lib/eecc/axi.ts, `currentValueAccounts`).
 *
 * Convención de importes: saldo deudor positivo (Debe − Haber).
 */
import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import type { ErGroup, EspGroup } from "./catalog";

type Dec = Prisma.Decimal;

export interface InvItem {
    accountId: string;
    position: number;
    code: string | null;
    description: string;
    unit: string | null;
    quantity: Dec;
    unitCost: Dec;
    lastPurchaseDate: string | null;
}
export interface InvAccount { id: string; code: string; name: string; imputable: boolean; espGroup: EspGroup | null; monetary: boolean | null; erGroup: ErGroup | null }
export interface InvInput {
    fiscalYear: { startDate: string; endDate: string };
    items: readonly InvItem[];
    accounts: readonly InvAccount[];
    /** Saldos del libro histórico al cierre, sin el asiento de existencia final de este ejercicio. */
    ledgerBalances: ReadonlyMap<string, Dec>;
    cmvAccountId: string | null;
}
export interface InvRow { accountId: string; items: number; finalValue: Dec; ledger: Dec; adjustment: Dec }
export interface InvIssue { level: "BLOCK" | "WARN"; code: string; message: string; accountId?: string }
export interface InvEntryLine { accountId: string; debit: Dec; credit: Dec; memo: string }
export interface InvResult {
    rows: InvRow[];
    total: { finalValue: Dec; ledger: Dec; adjustment: Dec };
    /** Saldo de la cuenta del costo antes y después del asiento (null si no hay cuenta elegida). */
    cmv: { accountId: string | null; before: Dec | null; after: Dec | null };
    entryLines: InvEntryLine[];
    issues: InvIssue[];
    blocked: boolean;
}

export const itemValue = (i: Pick<InvItem, "quantity" | "unitCost">) => roundMoney(i.quantity.mul(i.unitCost));
const lbl = (a: InvAccount) => `${a.code} ${a.name}`;
const rowsText = (xs: number[]) => (xs.length > 10 ? `${xs.slice(0, 10).join(", ")} y ${xs.length - 10} más` : xs.join(", "));
export const INV_ENTRY_MEMO = "Existencia final según recuento (costo de la última compra)";
export const CMV_ENTRY_MEMO = "Costo de las mercaderías vendidas (por diferencia de inventarios)";

export function computeInventory(input: InvInput): InvResult {
    const issues: InvIssue[] = [];
    const block = (code: string, message: string, accountId?: string) => issues.push({ level: "BLOCK", code, message, ...(accountId ? { accountId } : {}) });
    const warn = (code: string, message: string, accountId?: string) => issues.push({ level: "WARN", code, message, ...(accountId ? { accountId } : {}) });
    const byId = new Map(input.accounts.map((a) => [a.id, a]));
    const { startDate, endDate } = input.fiscalYear;

    if (input.items.length === 0) block("NO_ITEMS", "Importá la planilla de inventario del cliente al cierre.");

    const cmv = input.cmvAccountId ? byId.get(input.cmvAccountId) ?? null : null;
    if (!input.cmvAccountId) block("CMV_ACCOUNT", "Elegí la cuenta del costo de las mercaderías vendidas.");
    else if (!cmv || !cmv.imputable || cmv.espGroup !== "RESULT") block("CMV_ACCOUNT", "La cuenta del costo tiene que ser una cuenta imputable de resultado del plan del cliente.");
    else if (cmv.erGroup !== "COST") warn("CMV_ATTRIBUTES", `${lbl(cmv)} no tiene el renglón «Costo de ventas» en los atributos de EECC: revisalo.`, cmv.id);

    // Valor del recuento por cuenta.
    const byAccount = new Map<string, { items: number; value: Dec }>();
    for (const it of input.items) {
        const r = byAccount.get(it.accountId) ?? { items: 0, value: ZERO };
        r.items += 1;
        r.value = r.value.add(itemValue(it));
        byAccount.set(it.accountId, r);
    }
    const rows: InvRow[] = [];
    for (const [accountId, r] of byAccount) {
        const a = byId.get(accountId);
        if (!a) { block("ACCOUNT_UNKNOWN", "Hay artículos imputados a cuentas que no están en el plan del cliente."); continue; }
        if (!a.imputable) block("ACCOUNT_NOT_IMPUTABLE", `La cuenta ${lbl(a)} no es imputable.`, a.id);
        if (a.monetary === true) block("ACCOUNT_MONETARY", `${lbl(a)} está marcada como monetaria: los bienes de cambio son partidas no monetarias (cambialo en los atributos de EECC).`, a.id);
        else if (a.espGroup !== "INVENTORIES" || a.monetary === null) warn("ACCOUNT_ATTRIBUTES", `${lbl(a)} debería tener el rubro «Bienes de cambio» y ser no monetaria en los atributos de EECC.`, a.id);
        if (input.cmvAccountId && accountId === input.cmvAccountId) block("CMV_ACCOUNT", "La cuenta del costo no puede ser una de las cuentas del inventario.");
        const ledger = input.ledgerBalances.get(accountId) ?? ZERO;
        rows.push({ accountId, items: r.items, finalValue: r.value, ledger, adjustment: r.value.sub(ledger) });
    }
    const codeOf = (id: string) => byId.get(id)?.code ?? "";
    rows.sort((x, y) => codeOf(x.accountId).localeCompare(codeOf(y.accountId), "es", { numeric: true }));

    // Cuentas de bienes de cambio con saldo que no figuran en el recuento.
    for (const a of input.accounts) {
        if (a.espGroup !== "INVENTORIES" || byAccount.has(a.id)) continue;
        const b = input.ledgerBalances.get(a.id) ?? ZERO;
        if (!b.isZero()) warn("UNCOUNTED_ACCOUNT", `${lbl(a)} tiene saldo (${b.toFixed(2)}) y no figura en el recuento: el asiento no la modifica.`, a.id);
    }

    // Controles de los artículos (posición = fila de la planilla).
    const after: number[] = [], before: number[] = [], zero: number[] = [];
    for (const it of input.items) {
        if (it.lastPurchaseDate && it.lastPurchaseDate > endDate) after.push(it.position);
        if (it.lastPurchaseDate && it.lastPurchaseDate < startDate) before.push(it.position);
        if (it.quantity.gt(0) && it.unitCost.isZero()) zero.push(it.position);
    }
    if (after.length) warn("PURCHASE_AFTER_CLOSE", `Artículos con la última compra posterior al cierre (filas ${rowsText(after)}): el costo tiene que ser el de la última compra hasta el cierre.`);
    if (before.length) warn("PURCHASE_BEFORE_YEAR", `Artículos sin compras en el ejercicio (filas ${rowsText(before)}): verificá que ese costo represente el valor corriente al cierre.`);
    if (zero.length) warn("ZERO_COST", `Artículos con existencia y costo cero (filas ${rowsText(zero)}).`);

    // Asiento: cuentas de inventario al valor del recuento contra el costo.
    const entryLines: InvEntryLine[] = [];
    const push = (accountId: string, amount: Dec, memo: string) => {
        if (amount.isZero()) return;
        entryLines.push({ accountId, debit: amount.gt(0) ? amount : ZERO, credit: amount.lt(0) ? amount.abs() : ZERO, memo });
    };
    for (const r of rows) push(r.accountId, r.adjustment, INV_ENTRY_MEMO);
    const net = sum(rows.map((r) => r.adjustment));
    if (input.cmvAccountId) push(input.cmvAccountId, net.neg(), CMV_ENTRY_MEMO);
    entryLines.sort((x, y) => Number(y.debit.gt(0)) - Number(x.debit.gt(0)) || codeOf(x.accountId).localeCompare(codeOf(y.accountId), "es", { numeric: true }));

    const cmvBefore = input.cmvAccountId ? input.ledgerBalances.get(input.cmvAccountId) ?? ZERO : null;
    return {
        rows,
        total: { finalValue: sum(rows.map((r) => r.finalValue)), ledger: sum(rows.map((r) => r.ledger)), adjustment: net },
        cmv: { accountId: input.cmvAccountId, before: cmvBefore, after: cmvBefore === null ? null : cmvBefore.sub(net) },
        entryLines, issues, blocked: issues.some((i) => i.level === "BLOCK"),
    };
}

/** Cuenta del costo sugerida: la única cuenta imputable de resultado con renglón «Costo de ventas», o la única que lo nombra. */
export function suggestCmvAccount(accounts: readonly InvAccount[]): string | null {
    const result = accounts.filter((a) => a.imputable && a.espGroup === "RESULT");
    const byGroup = result.filter((a) => a.erGroup === "COST");
    if (byGroup.length === 1) return byGroup[0].id;
    const n = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    const byName = (byGroup.length ? byGroup : result).filter((a) => /\bcmv\b|costo de (las )?(mercaderias|ventas|productos)/.test(n(a.name)));
    return byName.length === 1 ? byName[0].id : null;
}

const s2 = (x: Dec) => x.toFixed(2);

/** Papel de trabajo serializable (importes como texto). Los artículos quedan en su tabla. */
export function serializeInventory(r: InvResult) {
    return {
        rows: r.rows.map((x) => ({ accountId: x.accountId, items: x.items, finalValue: s2(x.finalValue), ledger: s2(x.ledger), adjustment: s2(x.adjustment) })),
        total: { finalValue: s2(r.total.finalValue), ledger: s2(r.total.ledger), adjustment: s2(r.total.adjustment) },
        cmv: { accountId: r.cmv.accountId, before: r.cmv.before ? s2(r.cmv.before) : null, after: r.cmv.after ? s2(r.cmv.after) : null },
        entryLines: r.entryLines.map((l) => ({ accountId: l.accountId, debit: s2(l.debit), credit: s2(l.credit), memo: l.memo })),
        issues: r.issues,
        blocked: r.blocked,
    };
}
export type InvPaper = ReturnType<typeof serializeInventory>;

/** Texto estable de los datos que determinan el resultado (huella: si cambia, el cálculo quedó viejo). */
export function inventoryCanonical(input: InvInput, r: InvResult): string {
    const q = (x: Dec) => x.toFixed(4);
    return JSON.stringify({
        fy: input.fiscalYear, cmv: input.cmvAccountId,
        items: [...input.items].sort((a, b) => a.position - b.position).map((i) => [i.position, i.accountId, i.code, i.description, i.unit, q(i.quantity), q(i.unitCost), i.lastPurchaseDate]),
        ledger: [...r.rows.map((x) => [x.accountId, s2(x.ledger)]), [r.cmv.accountId, r.cmv.before ? s2(r.cmv.before) : null]],
        entry: r.entryLines.map((l) => [l.accountId, s2(l.debit), s2(l.credit)]),
        issues: r.issues.map((i) => [i.level, i.code, i.accountId ?? ""]),
    });
}

// ── Planilla de inventario ────────────────────────────────────────────────────

export const INVENTORY_MAX_ITEMS = 5_000;
export interface SheetIssue { level: "ERROR" | "WARN"; row: number | null; message: string }
/** `position`: fila de la planilla (1 = primera fila del archivo). */
export interface ParsedInventory { items: InvItem[]; issues: SheetIssue[] }

const norm = (v: unknown) => String(v ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
const text = (v: unknown, max: number) => { const t = String(v ?? "").replace(/\s+/g, " ").trim(); return t === "" ? null : t.slice(0, max); };

/** Número con hasta 4 decimales (coma o punto decimal; separadores de miles). "EMPTY" si la celda está vacía; null si no es válido. */
export function parseQuantity(raw: unknown): Dec | null | "EMPTY" {
    if (raw === null || raw === undefined) return "EMPTY";
    if (typeof raw === "number") return Number.isFinite(raw) ? D(raw).toDecimalPlaces(4) : null;
    let t = String(raw).trim().replace(/\$|\s/g, "");
    if (t === "") return "EMPTY";
    let neg = false;
    if (t.startsWith("-")) { neg = true; t = t.slice(1); }
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$|^\d+,\d+$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
    else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
    if (!/^\d+(\.\d+)?$/.test(t)) return null;
    const v = D(t).toDecimalPlaces(4);
    return neg ? v.neg() : v;
}

/** Fecha de la planilla: número de serie de Excel, dd/mm/aaaa o aaaa-mm-dd. "EMPTY" si está vacía; null si no es válida. */
export function parseSheetDate(raw: unknown): string | null | "EMPTY" {
    if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) return "EMPTY";
    if (typeof raw === "number") {
        if (!Number.isInteger(raw) || raw < 1 || raw > 2_958_465) return null;
        return new Date(Date.UTC(1899, 11, 30) + raw * 86_400_000).toISOString().slice(0, 10);
    }
    const t = String(raw).trim();
    let y: number, m: number, d: number;
    let mt = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (mt) { d = +mt[1]; m = +mt[2]; y = +mt[3]; }
    else if ((mt = t.match(/^(\d{4})-(\d{2})-(\d{2})$/))) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }
    else return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return dt.toISOString().slice(0, 10);
}

type Col = "desc" | "qty" | "cost" | "total" | "code" | "unit" | "date" | "account";
function columnOf(h: string): Col | null {
    if (h === "") return null;
    if (/^cuenta/.test(h)) return "account";
    if (/^((costo|valor|importe|precio) )?total|^importe$|^subtotal/.test(h)) return "total";
    if (/^costo unit|^(costo|precio|valor)( unitario| unit\.?| de (la )?ultima compra| ultima compra| de reposicion)?$/.test(h)) return "cost";
    if (/^(cantidad|cant\.?|stock|existencia)/.test(h)) return "qty";
    if (/^(descripcion|articulo|detalle|producto|item|mercaderia)/.test(h)) return "desc";
    if (/^(codigo|cod\.?|sku)( (del )?(articulo|producto))?$/.test(h)) return "code";
    if (/^(unidad|u\.? ?m\.?|um)( de medida)?$/.test(h)) return "unit";
    if (/fecha/.test(h)) return "date";
    return null;
}

/**
 * Lee la planilla de inventario (filas de celdas ya extraídas del Excel o CSV).
 * La primera fila con descripción, cantidad y costo es el encabezado. Columnas
 * opcionales: código, unidad, fecha de la última compra, cuenta (código del
 * plan; si falta, la cuenta elegida) y total (se controla contra cantidad × costo).
 */
export function parseInventorySheet(rows: readonly (readonly unknown[])[], plan: readonly { id: string; code: string; legacyCode: string | null }[], defaultAccountId: string | null): ParsedInventory {
    const issues: SheetIssue[] = [];
    const err = (row: number | null, message: string) => issues.push({ level: "ERROR", row, message });
    const items: InvItem[] = [];
    let header = -1;
    let cols = new Map<Col, number>();
    for (let r = 0; r < Math.min(rows.length, 30); r++) {
        const m = new Map<Col, number>();
        rows[r].forEach((c, i) => { const k = columnOf(norm(c)); if (k && !m.has(k)) m.set(k, i); });
        if (m.has("desc") && m.has("qty") && m.has("cost")) { header = r; cols = m; break; }
    }
    if (header < 0) { err(null, "No se encontró el encabezado: la planilla necesita las columnas «Descripción», «Cantidad» y «Costo unitario»."); return { items, issues }; }
    if (!cols.has("account") && !defaultAccountId) { err(null, "La planilla no tiene columna «Cuenta»: elegí la cuenta de bienes de cambio."); return { items, issues }; }
    const nc = (c: string) => c.replace(/\s/g, "");
    const byCode = new Map<string, string>();
    for (const a of plan) { byCode.set(nc(a.code), a.id); if (a.legacyCode) byCode.set(nc(a.legacyCode), a.id); }
    const cell = (row: readonly unknown[], k: Col) => (cols.has(k) ? row[cols.get(k)!] : undefined);

    for (let r = header + 1; r < rows.length; r++) {
        const row = rows[r];
        const n = r + 1;
        if (row.every((c) => String(c ?? "").trim() === "")) continue;
        const desc = text(cell(row, "desc"), 200);
        const qty = parseQuantity(cell(row, "qty"));
        const cost = parseQuantity(cell(row, "cost"));
        // Filas de totales o subtítulos sin cantidad ni costo: se ignoran.
        if (qty === "EMPTY" && cost === "EMPTY") continue;
        if (!desc) { err(n, `Fila ${n}: falta la descripción.`); continue; }
        if (qty === null || qty === "EMPTY" || qty.isNegative()) { err(n, `Fila ${n}: cantidad inválida.`); continue; }
        if (cost === null || cost === "EMPTY" || cost.isNegative()) { err(n, `Fila ${n}: costo unitario inválido.`); continue; }
        if (qty.gt("99999999999999") || cost.gt("99999999999999")) { err(n, `Fila ${n}: importe fuera de rango.`); continue; }
        const date = parseSheetDate(cell(row, "date"));
        if (date === null) { err(n, `Fila ${n}: fecha inválida (usá dd/mm/aaaa).`); continue; }
        let accountId = defaultAccountId;
        const acc = text(cell(row, "account"), 40);
        if (acc) {
            const id = byCode.get(nc(acc));
            if (!id) { err(n, `Fila ${n}: la cuenta ${acc} no está en el plan del cliente.`); continue; }
            accountId = id;
        }
        if (!accountId) { err(n, `Fila ${n}: falta la cuenta.`); continue; }
        const total = parseQuantity(cell(row, "total"));
        if (total !== "EMPTY" && total !== null && !roundMoney(total).equals(roundMoney(qty.mul(cost)))) {
            issues.push({ level: "WARN", row: n, message: `Fila ${n}: el total de la planilla (${roundMoney(total).toFixed(2)}) no es cantidad × costo (${roundMoney(qty.mul(cost)).toFixed(2)}); se usa cantidad × costo.` });
        }
        if (items.length >= INVENTORY_MAX_ITEMS) { err(null, `La planilla tiene más de ${INVENTORY_MAX_ITEMS} artículos.`); break; }
        items.push({ accountId, position: n, code: text(cell(row, "code"), 60), description: desc, unit: text(cell(row, "unit"), 20), quantity: qty, unitCost: cost, lastPurchaseDate: date === "EMPTY" ? null : date });
    }
    if (items.length === 0 && !issues.some((i) => i.level === "ERROR")) err(null, "La planilla no tiene artículos.");
    return { items, issues };
}

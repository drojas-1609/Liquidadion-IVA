/**
 * Inversiones al cierre — etapa EECC E3c.
 * Lógica pura: valuación de la tenencia al cierre con la cotización de la
 * planilla del cliente, asiento de valuación contra una cuenta de resultados
 * financieros y por tenencia, y lectura de esa planilla.
 *
 * Criterios (decisión del estudio, 12/12/2026):
 *  · Valor al cierre = cantidad × cotización (valor de la cuotaparte, precio del
 *    título o, para un plazo fijo, capital más intereses devengados) × tipo de
 *    cambio si la inversión está en moneda extranjera; redondeado al centavo por
 *    renglón. Cantidades, cotizaciones y tipos de cambio con hasta 6 decimales.
 *  · Asiento al cierre, en el libro histórico: cada cuenta de inversiones se lleva
 *    al valor de la planilla contra la cuenta de resultados financieros y por
 *    tenencia elegida (la diferencia es el resultado del ejercicio por valuación).
 *  · Ajuste por inflación: las inversiones no monetarias (FCI, títulos) quedan a
 *    valor corriente del cierre y no se reexpresan (RT 54 ¶187); la diferencia de
 *    reexpresión pasa a la misma cuenta de resultados (lib/eecc/axi.ts,
 *    `currentValueAccounts`). Las monetarias (plazos fijos en pesos) no se
 *    reexpresan de por sí.
 *
 * Convención de importes: saldo deudor positivo (Debe − Haber).
 */
import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import type { ErGroup, EspGroup } from "./catalog";
import { parseSheetDate } from "./inventory";

type Dec = Prisma.Decimal;

export const INVESTMENT_KINDS = ["FCI", "TERM_DEPOSIT", "SECURITY", "OTHER"] as const;
export type InvestmentKind = (typeof INVESTMENT_KINDS)[number];
export const INVESTMENT_KIND_LABEL: Record<InvestmentKind, string> = {
    FCI: "Fondo común de inversión", TERM_DEPOSIT: "Plazo fijo", SECURITY: "Títulos y acciones", OTHER: "Otra inversión",
};

export interface InvtItem {
    accountId: string;
    position: number;
    kind: InvestmentKind;
    description: string;
    /** Código ISO de la moneda ("ARS" para pesos). */
    currency: string;
    quantity: Dec;
    unitPrice: Dec;
    /** Tipo de cambio al cierre (null en pesos). */
    exchangeRate: Dec | null;
    maturityDate: string | null;
}
export interface InvtAccount { id: string; code: string; name: string; imputable: boolean; espGroup: EspGroup | null; monetary: boolean | null; erGroup: ErGroup | null }
export interface InvtInput {
    fiscalYear: { startDate: string; endDate: string };
    items: readonly InvtItem[];
    accounts: readonly InvtAccount[];
    /** Saldos del libro histórico al cierre, sin el asiento de valuación de este ejercicio. */
    ledgerBalances: ReadonlyMap<string, Dec>;
    resultAccountId: string | null;
}
export interface InvtRow { accountId: string; items: number; closingValue: Dec; ledger: Dec; adjustment: Dec }
export interface InvtIssue { level: "BLOCK" | "WARN"; code: string; message: string; accountId?: string }
export interface InvtEntryLine { accountId: string; debit: Dec; credit: Dec; memo: string }
export interface InvtResult {
    rows: InvtRow[];
    total: { closingValue: Dec; ledger: Dec; adjustment: Dec };
    /** Saldo de la cuenta de resultados antes y después del asiento (null si no hay cuenta elegida). */
    result: { accountId: string | null; before: Dec | null; after: Dec | null };
    entryLines: InvtEntryLine[];
    issues: InvtIssue[];
    blocked: boolean;
}

export const investmentValue = (i: Pick<InvtItem, "quantity" | "unitPrice" | "exchangeRate">) =>
    roundMoney(i.quantity.mul(i.unitPrice).mul(i.exchangeRate ?? 1));
const lbl = (a: InvtAccount) => `${a.code} ${a.name}`;
const rowsText = (xs: number[]) => (xs.length > 10 ? `${xs.slice(0, 10).join(", ")} y ${xs.length - 10} más` : xs.join(", "));
export const INVT_ENTRY_MEMO = "Inversiones valuadas a la cotización del cierre";
export const INVT_RESULT_MEMO = "Resultado por tenencia y valuación de inversiones";

export function computeInvestments(input: InvtInput): InvtResult {
    const issues: InvtIssue[] = [];
    const block = (code: string, message: string, accountId?: string) => issues.push({ level: "BLOCK", code, message, ...(accountId ? { accountId } : {}) });
    const warn = (code: string, message: string, accountId?: string) => issues.push({ level: "WARN", code, message, ...(accountId ? { accountId } : {}) });
    const byId = new Map(input.accounts.map((a) => [a.id, a]));
    const { endDate } = input.fiscalYear;

    if (input.items.length === 0) block("NO_ITEMS", "Importá la planilla de inversiones del cliente al cierre.");

    const res = input.resultAccountId ? byId.get(input.resultAccountId) ?? null : null;
    if (!input.resultAccountId) block("RESULT_ACCOUNT", "Elegí la cuenta de resultados financieros y por tenencia.");
    else if (!res || !res.imputable || res.espGroup !== "RESULT") block("RESULT_ACCOUNT", "La cuenta del resultado tiene que ser una cuenta imputable de resultado del plan del cliente.");
    else if (res.erGroup !== "FIN_HOLDING") warn("RESULT_ATTRIBUTES", `${lbl(res)} no tiene el renglón «Resultados financieros y por tenencia» en los atributos de EECC: revisalo.`, res.id);

    // Valor al cierre por cuenta y tipos de inversión de cada cuenta.
    const byAccount = new Map<string, { items: number; value: Dec; kinds: Set<InvestmentKind> }>();
    for (const it of input.items) {
        const r = byAccount.get(it.accountId) ?? { items: 0, value: ZERO, kinds: new Set<InvestmentKind>() };
        r.items += 1;
        r.value = r.value.add(investmentValue(it));
        r.kinds.add(it.kind);
        byAccount.set(it.accountId, r);
    }
    const rows: InvtRow[] = [];
    for (const [accountId, r] of byAccount) {
        const a = byId.get(accountId);
        if (!a) { block("ACCOUNT_UNKNOWN", "Hay inversiones imputadas a cuentas que no están en el plan del cliente."); continue; }
        if (!a.imputable) block("ACCOUNT_NOT_IMPUTABLE", `La cuenta ${lbl(a)} no es imputable.`, a.id);
        if (a.espGroup !== "INVESTMENTS") warn("ACCOUNT_ATTRIBUTES", `${lbl(a)} debería tener el rubro «Inversiones» en los atributos de EECC.`, a.id);
        const marketKinds = r.kinds.has("FCI") || r.kinds.has("SECURITY");
        if (marketKinds && a.monetary === true) warn("ACCOUNT_MONETARY", `${lbl(a)} tiene fondos o títulos (valor de mercado) y está marcada como monetaria: el AXI no la tratará como valor corriente; revisá los atributos de EECC.`, a.id);
        if (r.kinds.size === 1 && r.kinds.has("TERM_DEPOSIT") && a.monetary === false) warn("ACCOUNT_MONETARY", `${lbl(a)} tiene sólo plazos fijos y está marcada como no monetaria: un plazo fijo en pesos es una partida monetaria.`, a.id);
        if (input.resultAccountId && accountId === input.resultAccountId) block("RESULT_ACCOUNT", "La cuenta del resultado no puede ser una de las cuentas de inversiones.");
        const ledger = input.ledgerBalances.get(accountId) ?? ZERO;
        rows.push({ accountId, items: r.items, closingValue: r.value, ledger, adjustment: r.value.sub(ledger) });
    }
    const codeOf = (id: string) => byId.get(id)?.code ?? "";
    rows.sort((x, y) => codeOf(x.accountId).localeCompare(codeOf(y.accountId), "es", { numeric: true }));

    // Cuentas de inversiones con saldo que no figuran en la planilla.
    for (const a of input.accounts) {
        if (a.espGroup !== "INVESTMENTS" || byAccount.has(a.id)) continue;
        const b = input.ledgerBalances.get(a.id) ?? ZERO;
        if (!b.isZero()) warn("UNCOUNTED_ACCOUNT", `${lbl(a)} tiene saldo (${b.toFixed(2)}) y no figura en la planilla: el asiento no la modifica.`, a.id);
    }

    // Controles de los renglones (posición = fila de la planilla).
    const matured: number[] = [], zero: number[] = [];
    for (const it of input.items) {
        if (it.kind === "TERM_DEPOSIT" && it.maturityDate && it.maturityDate <= endDate) matured.push(it.position);
        if (it.quantity.gt(0) && it.unitPrice.isZero()) zero.push(it.position);
    }
    if (matured.length) warn("MATURED", `Plazos fijos vencidos al cierre (filas ${rowsText(matured)}): si se cobraron o renovaron, la tenencia al cierre es otra.`);
    if (zero.length) warn("ZERO_PRICE", `Inversiones con tenencia y cotización cero (filas ${rowsText(zero)}).`);

    // Asiento: cuentas de inversiones al valor de cierre contra el resultado.
    const entryLines: InvtEntryLine[] = [];
    const push = (accountId: string, amount: Dec, memo: string) => {
        if (amount.isZero()) return;
        entryLines.push({ accountId, debit: amount.gt(0) ? amount : ZERO, credit: amount.lt(0) ? amount.abs() : ZERO, memo });
    };
    for (const r of rows) push(r.accountId, r.adjustment, INVT_ENTRY_MEMO);
    const net = sum(rows.map((r) => r.adjustment));
    if (input.resultAccountId) push(input.resultAccountId, net.neg(), INVT_RESULT_MEMO);
    entryLines.sort((x, y) => Number(y.debit.gt(0)) - Number(x.debit.gt(0)) || codeOf(x.accountId).localeCompare(codeOf(y.accountId), "es", { numeric: true }));

    const before = input.resultAccountId ? input.ledgerBalances.get(input.resultAccountId) ?? ZERO : null;
    return {
        rows,
        total: { closingValue: sum(rows.map((r) => r.closingValue)), ledger: sum(rows.map((r) => r.ledger)), adjustment: net },
        result: { accountId: input.resultAccountId, before, after: before === null ? null : before.sub(net) },
        entryLines, issues, blocked: issues.some((i) => i.level === "BLOCK"),
    };
}

const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Cuenta de resultados sugerida: la única imputable con renglón «Resultados financieros y por tenencia» que nombra la tenencia o las inversiones, o la única del renglón. */
export function suggestResultAccount(accounts: readonly InvtAccount[]): string | null {
    const result = accounts.filter((a) => a.imputable && a.espGroup === "RESULT");
    const byGroup = result.filter((a) => a.erGroup === "FIN_HOLDING");
    const byName = (byGroup.length ? byGroup : result).filter((a) => /tenencia|inversion|valuacion|cotizacion/.test(plain(a.name)));
    if (byName.length === 1) return byName[0].id;
    return byGroup.length === 1 ? byGroup[0].id : null;
}

const s2 = (x: Dec) => x.toFixed(2);

/** Papel de trabajo serializable (importes como texto). Los renglones quedan en su tabla. */
export function serializeInvestments(r: InvtResult) {
    return {
        rows: r.rows.map((x) => ({ accountId: x.accountId, items: x.items, closingValue: s2(x.closingValue), ledger: s2(x.ledger), adjustment: s2(x.adjustment) })),
        total: { closingValue: s2(r.total.closingValue), ledger: s2(r.total.ledger), adjustment: s2(r.total.adjustment) },
        result: { accountId: r.result.accountId, before: r.result.before ? s2(r.result.before) : null, after: r.result.after ? s2(r.result.after) : null },
        entryLines: r.entryLines.map((l) => ({ accountId: l.accountId, debit: s2(l.debit), credit: s2(l.credit), memo: l.memo })),
        issues: r.issues,
        blocked: r.blocked,
    };
}
export type InvtPaper = ReturnType<typeof serializeInvestments>;

/** Texto estable de los datos que determinan el resultado (huella: si cambia, el cálculo quedó viejo). */
export function investmentsCanonical(input: InvtInput, r: InvtResult): string {
    const q = (x: Dec | null) => (x === null ? null : x.toFixed(6));
    return JSON.stringify({
        fy: input.fiscalYear, result: input.resultAccountId,
        items: [...input.items].sort((a, b) => a.position - b.position).map((i) => [i.position, i.accountId, i.kind, i.description, i.currency, q(i.quantity), q(i.unitPrice), q(i.exchangeRate), i.maturityDate]),
        ledger: [...r.rows.map((x) => [x.accountId, s2(x.ledger)]), [r.result.accountId, r.result.before ? s2(r.result.before) : null]],
        entry: r.entryLines.map((l) => [l.accountId, s2(l.debit), s2(l.credit)]),
        issues: r.issues.map((i) => [i.level, i.code, i.accountId ?? ""]),
    });
}

// ── Planilla de inversiones ───────────────────────────────────────────────────

export const INVESTMENTS_MAX_ITEMS = 2_000;
export interface InvtSheetIssue { level: "ERROR" | "WARN"; row: number | null; message: string }
/** `position`: fila de la planilla (1 = primera fila del archivo). */
export interface ParsedInvestments { items: InvtItem[]; issues: InvtSheetIssue[] }

const norm = (v: unknown) => plain(String(v ?? "")).replace(/\s+/g, " ").trim();
const text = (v: unknown, max: number) => { const t = String(v ?? "").replace(/\s+/g, " ").trim(); return t === "" ? null : t.slice(0, max); };

/** Número con hasta 6 decimales (coma o punto decimal; separadores de miles). "EMPTY" si la celda está vacía; null si no es válido. */
export function parseAmount6(raw: unknown): Dec | null | "EMPTY" {
    if (raw === null || raw === undefined) return "EMPTY";
    if (typeof raw === "number") return Number.isFinite(raw) ? D(raw).toDecimalPlaces(6) : null;
    let t = String(raw).trim().replace(/US\$|U\$S|\$|\s/gi, "");
    if (t === "") return "EMPTY";
    let neg = false;
    if (t.startsWith("-")) { neg = true; t = t.slice(1); }
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$|^\d+,\d+$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
    else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
    if (!/^\d+(\.\d+)?$/.test(t)) return null;
    const v = D(t).toDecimalPlaces(6);
    return neg ? v.neg() : v;
}

/** Tipo de inversión a partir del texto de la columna «Tipo» o de la descripción. */
export function kindOf(raw: string): InvestmentKind | null {
    const t = plain(raw);
    if (/\bfci\b|fondo comun|fondo de inversion|cuotapart/.test(t)) return "FCI";
    if (/plazo fijo|^p\.? ?f\.?$|\bpf\b|deposito a plazo/.test(t)) return "TERM_DEPOSIT";
    if (/accion|titulo|bono|cedear|obligacion negociable|^on\b|\bon\s|letra|lecap|valor(es)? negociable/.test(t)) return "SECURITY";
    if (/^otr[ao]s?/.test(t)) return "OTHER";
    return null;
}

/** Moneda normalizada (ISO de 3 letras) o null si no se reconoce. */
export function currencyOf(raw: string): string | null {
    const t = plain(raw).replace(/\s/g, "");
    if (t === "" || t === "ars" || t === "$" || /^pesos?(argentinos?)?$/.test(t)) return "ARS";
    if (t === "usd" || t === "us$" || t === "u$s" || /^dolar(es)?(estadounidenses?)?$/.test(t)) return "USD";
    if (t === "eur" || /^euros?$/.test(t)) return "EUR";
    return /^[a-z]{3}$/.test(t) ? t.toUpperCase() : null;
}

type Col = "kind" | "desc" | "qty" | "price" | "fx" | "currency" | "maturity" | "account" | "total";
function columnOf(h: string): Col | null {
    if (h === "") return null;
    if (/^cuenta/.test(h)) return "account";
    if (/^(tipo de cambio|t\.? ?c\.?|cotizacion del (dolar|euro)|cambio)$/.test(h)) return "fx";
    if (/^(tipo|clase|tipo de inversion|instrumento)$/.test(h)) return "kind";
    if (/^moneda/.test(h)) return "currency";
    if (/vencimiento/.test(h)) return "maturity";
    if (/^(valuacion|valor (al cierre|total|de mercado)|importe( total)?$|total|saldo|subtotal)/.test(h)) return "total";
    if (/^(cotizacion|precio|valor (de la )?cuotaparte|valor unitario|vcp|v\.?c\.?p\.?)/.test(h)) return "price";
    if (/^(cantidad|cant\.?|cuotapartes|nominales|valor nominal|v\.? ?n\.?|capital)/.test(h)) return "qty";
    if (/^(descripcion|especie|fondo|detalle|inversion|titulo|banco|entidad)/.test(h)) return "desc";
    return null;
}

/**
 * Lee la planilla de inversiones (filas de celdas ya extraídas del Excel o CSV).
 * La primera fila con descripción y con cantidad y cotización (o con valuación)
 * es el encabezado. Columnas opcionales: tipo, moneda, tipo de cambio,
 * vencimiento, cuenta (código del plan; si falta, la cuenta elegida) y valuación
 * (se controla contra cantidad × cotización × tipo de cambio). Un renglón con
 * sólo la valuación (p. ej. un plazo fijo) se toma como cantidad 1.
 */
export function parseInvestmentsSheet(rows: readonly (readonly unknown[])[], plan: readonly { id: string; code: string; legacyCode: string | null }[], defaultAccountId: string | null): ParsedInvestments {
    const issues: InvtSheetIssue[] = [];
    const err = (row: number | null, message: string) => issues.push({ level: "ERROR", row, message });
    const items: InvtItem[] = [];
    let header = -1;
    let cols = new Map<Col, number>();
    for (let r = 0; r < Math.min(rows.length, 30); r++) {
        const m = new Map<Col, number>();
        rows[r].forEach((c, i) => { const k = columnOf(norm(c)); if (k && !m.has(k)) m.set(k, i); });
        if (m.has("desc") && ((m.has("qty") && m.has("price")) || m.has("total"))) { header = r; cols = m; break; }
    }
    if (header < 0) { err(null, "No se encontró el encabezado: la planilla necesita «Descripción» y «Cantidad» con «Cotización», o una columna «Valuación»."); return { items, issues }; }
    if (!cols.has("account") && !defaultAccountId) { err(null, "La planilla no tiene columna «Cuenta»: elegí la cuenta de inversiones."); return { items, issues }; }
    const nc = (c: string) => c.replace(/\s/g, "");
    const byCode = new Map<string, string>();
    for (const a of plan) { byCode.set(nc(a.code), a.id); if (a.legacyCode) byCode.set(nc(a.legacyCode), a.id); }
    const cell = (row: readonly unknown[], k: Col) => (cols.has(k) ? row[cols.get(k)!] : undefined);
    const LIMIT = "99999999999999";

    for (let r = header + 1; r < rows.length; r++) {
        const row = rows[r];
        const n = r + 1;
        if (row.every((c) => String(c ?? "").trim() === "")) continue;
        const desc = text(cell(row, "desc"), 200);
        let qty = parseAmount6(cell(row, "qty"));
        let price = parseAmount6(cell(row, "price"));
        const total = parseAmount6(cell(row, "total"));
        // Filas de subtítulos o de totales (sin descripción o sin importes): se ignoran.
        if (qty === "EMPTY" && price === "EMPTY" && (total === "EMPTY" || !desc)) continue;
        if (!desc) { err(n, `Fila ${n}: falta la descripción.`); continue; }
        const onlyTotal = qty === "EMPTY" && price === "EMPTY";
        if (onlyTotal && (total === null || total === "EMPTY" || total.isNegative())) { err(n, `Fila ${n}: valuación inválida.`); continue; }
        // Moneda y tipo de cambio.
        const curText = text(cell(row, "currency"), 20);
        const currency = curText ? currencyOf(curText) : "ARS";
        if (!currency) { err(n, `Fila ${n}: moneda no reconocida (${curText}).`); continue; }
        const fxRaw = parseAmount6(cell(row, "fx"));
        if (fxRaw === null || (fxRaw !== "EMPTY" && !fxRaw.gt(0))) { err(n, `Fila ${n}: tipo de cambio inválido.`); continue; }
        if (currency !== "ARS" && fxRaw === "EMPTY") { err(n, `Fila ${n}: la inversión está en ${currency}: falta el tipo de cambio al cierre.`); continue; }
        const fx = currency === "ARS" || fxRaw === "EMPTY" ? null : fxRaw;
        if (currency === "ARS" && fxRaw !== "EMPTY" && !fxRaw.equals(1)) issues.push({ level: "WARN", row: n, message: `Fila ${n}: tiene tipo de cambio pero la moneda es pesos; se ignora el tipo de cambio.` });
        if (onlyTotal) {
            // Sólo la valuación (en la moneda de la inversión): cantidad 1.
            qty = D(1);
            price = total;
        }
        if (qty === null || qty === "EMPTY" || qty.isNegative()) { err(n, `Fila ${n}: cantidad inválida.`); continue; }
        if (price === null || price === "EMPTY" || price.isNegative()) { err(n, `Fila ${n}: cotización inválida.`); continue; }
        if (qty.gt(LIMIT) || price.gt(LIMIT) || (fx && fx.gt(LIMIT))) { err(n, `Fila ${n}: importe fuera de rango.`); continue; }
        const kindText = text(cell(row, "kind"), 60);
        const kind = (kindText ? kindOf(kindText) : null) ?? kindOf(desc) ?? "OTHER";
        const maturity = parseSheetDate(cell(row, "maturity"));
        if (maturity === null) { err(n, `Fila ${n}: fecha de vencimiento inválida (usá dd/mm/aaaa).`); continue; }
        let accountId = defaultAccountId;
        const acc = text(cell(row, "account"), 40);
        if (acc) {
            const id = byCode.get(nc(acc));
            if (!id) { err(n, `Fila ${n}: la cuenta ${acc} no está en el plan del cliente.`); continue; }
            accountId = id;
        }
        if (!accountId) { err(n, `Fila ${n}: falta la cuenta.`); continue; }
        const item: InvtItem = { accountId, position: n, kind, description: desc, currency, quantity: qty, unitPrice: price, exchangeRate: fx, maturityDate: maturity === "EMPTY" ? null : maturity };
        if (!onlyTotal && total !== "EMPTY" && total !== null && !roundMoney(total).equals(investmentValue(item))) {
            issues.push({ level: "WARN", row: n, message: `Fila ${n}: la valuación de la planilla (${roundMoney(total).toFixed(2)}) no es cantidad × cotización${fx ? " × tipo de cambio" : ""} (${investmentValue(item).toFixed(2)}); se usa el cálculo.` });
        }
        if (items.length >= INVESTMENTS_MAX_ITEMS) { err(null, `La planilla tiene más de ${INVESTMENTS_MAX_ITEMS} inversiones.`); break; }
        items.push(item);
    }
    if (items.length === 0 && !issues.some((i) => i.level === "ERROR")) err(null, "La planilla no tiene inversiones.");
    return { items, issues };
}

/**
 * Asiento de APERTURA del ejercicio (Contabilidad → Ejercicios contables;
 * decisiones del estudio del 30/11/2026), funciones puras:
 *  · los saldos patrimoniales (activo, pasivo y patrimonio neto: cuentas 1, 2
 *    y 3) al inicio del ejercicio, cargados en una grilla o importados de un
 *    Excel/CSV del sistema anterior; no se graba si Debe ≠ Haber;
 *  · Proveedores y Deudores se pueden abrir POR FICHA (CUIT); lo no detallado
 *    queda en la línea general de la cuenta;
 *  · dos libros: valores históricos y ajustados por inflación (AXI, cargados
 *    del balance ajustado anterior), en asientos separados.
 */
import type { Prisma } from "@prisma/client";
import { D, roundMoney, ZERO } from "../decimal";
import { assertBalanced, type DraftEntry, type DraftLine } from "./journal";
import { normalizeCuit } from "../cuit";

type Dec = Prisma.Decimal;
export type Ledger = "HISTORIC" | "ADJUSTED";
export const LEDGER_LABEL: Record<Ledger, string> = { HISTORIC: "valores históricos", ADJUSTED: "ajustada por inflación" };

export interface OpeningLineInput {
    accountCode: string;
    debit: Dec;
    credit: Dec;
    /** CUIT de la ficha (Proveedores / Deudores por ventas), sin guiones. */
    cuit: string | null;
    name: string | null;
}

export interface OpeningIssue { row: number | null; message: string }

/** «1.234,56», «1234.56», «-1.234,56», «(1.234,56)» → Decimal; vacío → 0; otro texto → null. */
export function parseAmount(raw: unknown): Dec | null {
    if (raw === null || raw === undefined) return ZERO;
    if (typeof raw === "number") return Number.isFinite(raw) ? roundMoney(D(raw)) : null;
    let t = String(raw).trim().replace(/\$|\s/g, "");
    if (t === "" || t === "-") return ZERO;
    let neg = false;
    if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
    if (t.startsWith("-")) { neg = !neg; t = t.slice(1); }
    if (t.endsWith("-")) { neg = !neg; t = t.slice(0, -1); }
    // Coma decimal (es-AR) o punto decimal; los separadores de miles se quitan.
    if (/^\d{1,3}(\.\d{3})*(,\d+)?$|^\d+,\d+$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
    else if (/^\d{1,3}(,\d{3})*(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
    if (!/^\d+(\.\d+)?$/.test(t)) return null;
    const v = roundMoney(D(t));
    return neg ? v.neg() : v;
}

const norm = (v: unknown) => String(v ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

/**
 * Lee la planilla de saldos (filas de celdas ya extraídas del Excel o CSV). La
 * primera fila con «código» y «debe/haber» o «saldo» es el encabezado. Columnas
 * opcionales: CUIT, Nombre/Razón social. Un saldo único positivo es deudor y
 * negativo acreedor.
 */
export function parseOpeningSheet(rows: readonly (readonly unknown[])[]): { lines: OpeningLineInput[]; issues: OpeningIssue[] } {
    const issues: OpeningIssue[] = [];
    const headerAt = rows.findIndex((r) => r.some((c) => /^(codigo|cod\.?|cuenta nro|nro de cuenta|codigo de cuenta)$/.test(norm(c))) && r.some((c) => /^(debe|haber|saldo|saldo final|saldo al cierre)$/.test(norm(c))));
    if (headerAt < 0) return { lines: [], issues: [{ row: null, message: "No se encontró el encabezado: la planilla debe tener las columnas «Código» y «Debe»/«Haber» o «Saldo»." }] };
    const head = rows[headerAt].map(norm);
    const col = (re: RegExp) => head.findIndex((h) => re.test(h));
    const cCode = col(/^(codigo|cod\.?|cuenta nro|nro de cuenta|codigo de cuenta)$/);
    const cDebit = col(/^debe$/), cCredit = col(/^haber$/), cBalance = col(/^(saldo|saldo final|saldo al cierre)$/);
    const cCuit = col(/^(cuit|cuit\/cuil|documento)$/), cName = col(/^(nombre|razon social|denominacion|ficha)$/);
    const lines: OpeningLineInput[] = [];
    for (let i = headerAt + 1; i < rows.length; i++) {
        const r = rows[i];
        const code = String(r[cCode] ?? "").trim();
        if (code === "") continue;
        if (!/^[0-9][0-9.\- ]{0,38}$/.test(code)) { issues.push({ row: i + 1, message: `Código de cuenta inválido «${code.slice(0, 30)}».` }); continue; }
        let debit: Dec | null, credit: Dec | null;
        if (cDebit >= 0 || cCredit >= 0) {
            debit = cDebit >= 0 ? parseAmount(r[cDebit]) : ZERO;
            credit = cCredit >= 0 ? parseAmount(r[cCredit]) : ZERO;
        } else {
            const b = parseAmount(r[cBalance]);
            debit = b && b.isPositive() ? b : ZERO;
            credit = b && b.isNegative() ? b.abs() : ZERO;
            if (b === null) debit = null;
        }
        if (debit === null || credit === null) { issues.push({ row: i + 1, message: `Importe inválido en la cuenta ${code}.` }); continue; }
        if (debit.isNegative() || credit.isNegative()) { issues.push({ row: i + 1, message: `Importe negativo en Debe/Haber de la cuenta ${code}.` }); continue; }
        if (debit.isZero() && credit.isZero()) continue;
        let cuit: string | null = null;
        const rawCuit = cCuit >= 0 ? String(r[cCuit] ?? "").trim() : "";
        if (rawCuit !== "") {
            const c = normalizeCuit(rawCuit);
            if (!c.ok) { issues.push({ row: i + 1, message: `CUIT inválido «${rawCuit.slice(0, 20)}» en la cuenta ${code}.` }); continue; }
            cuit = c.value.replace(/-/g, "");
        }
        const name = cName >= 0 ? String(r[cName] ?? "").trim().slice(0, 200) || null : null;
        lines.push({ accountCode: code, debit, credit, cuit, name });
    }
    return { lines, issues };
}

/**
 * Planes importados: traduce los códigos del sistema anterior al código de la app.
 * Ambiguo (el código es a la vez una cuenta actual y el código anterior de OTRA
 * cuenta, o el mismo código anterior figura en dos cuentas): no se traduce y se avisa.
 */
export function translateLegacyCodes<L extends { accountCode: string }>(lines: readonly L[], plan: readonly { code: string; legacyCode: string | null }[]): { lines: L[]; issues: OpeningIssue[] } {
    const codes = new Set(plan.map((a) => a.code));
    const count = new Map<string, number>();
    for (const a of plan) if (a.legacyCode) count.set(a.legacyCode, (count.get(a.legacyCode) ?? 0) + 1);
    const legacy = new Map(plan.filter((a) => a.legacyCode && count.get(a.legacyCode) === 1).map((a) => [a.legacyCode!, a.code]));
    const issues: OpeningIssue[] = [];
    const out = lines.map((l, i) => {
        const c = l.accountCode;
        if ((count.get(c) ?? 0) > 1) { issues.push({ row: i + 1, message: `El código anterior ${c} corresponde a más de una cuenta del plan: usá el código de la app.` }); return l; }
        const target = legacy.get(c);
        if (!target || target === c) return l;
        if (codes.has(c)) { issues.push({ row: i + 1, message: `El código ${c} es una cuenta actual y también el código anterior de la cuenta ${target}: usá el código de la app.` }); return l; }
        return { ...l, accountCode: target };
    });
    return { lines: out, issues };
}

export interface PlanAccountForOpening { id: string; code: string; name: string; imputable: boolean; active: boolean; role: string | null }

/** Valida las líneas contra el plan: cuentas patrimoniales, imputables y activas; Debe = Haber. */
export function validateOpening(lines: readonly OpeningLineInput[], plan: readonly PlanAccountForOpening[]): OpeningIssue[] {
    const issues: OpeningIssue[] = [];
    const byCode = new Map(plan.map((a) => [a.code, a]));
    lines.forEach((l, i) => {
        const a = byCode.get(l.accountCode);
        if (!a) issues.push({ row: i + 1, message: `La cuenta ${l.accountCode} no existe en el plan de cuentas del cliente.` });
        else if (!a.imputable || !a.active) issues.push({ row: i + 1, message: `La cuenta ${l.accountCode} ${a.name} no es imputable o está inactiva.` });
        else if (!/^[123]\./.test(l.accountCode)) issues.push({ row: i + 1, message: `La cuenta ${l.accountCode} ${a.name} es de resultados: la apertura sólo lleva activo, pasivo y patrimonio neto.` });
        if (!l.debit.isZero() && !l.credit.isZero()) issues.push({ row: i + 1, message: `La cuenta ${l.accountCode} tiene importe en Debe y en Haber en la misma línea.` });
        // Detalle por ficha sólo en cuentas de deudores (1.03…) o de proveedores / deudas comerciales (2.01…).
        if (l.cuit && a && !(a.role === "SUPPLIERS" || a.role === "CUSTOMERS" || /^1\.03\.|^2\.01\./.test(a.code))) issues.push({ row: i + 1, message: `La cuenta ${l.accountCode} ${a.name} no admite detalle por ficha (sólo Deudores y Proveedores).` });
    });
    const debit = lines.reduce((s, l) => s.plus(l.debit), ZERO), credit = lines.reduce((s, l) => s.plus(l.credit), ZERO);
    if (!roundMoney(debit).equals(roundMoney(credit))) issues.push({ row: null, message: `El Debe (${debit.toFixed(2)}) no es igual al Haber (${credit.toFixed(2)}): diferencia ${debit.minus(credit).toFixed(2)}.` });
    if (lines.length === 0) issues.push({ row: null, message: "La apertura no tiene saldos." });
    return issues;
}

/** Asiento de apertura: una línea por cuenta y ficha (saldo neto), fechado el primer día del ejercicio. */
export function buildOpeningEntry(input: { startDate: string; ledger: Ledger; fiscalYearName: string; lines: readonly { accountId: string; counterpartyId: string | null; debit: Dec; credit: Dec; memo: string }[] }): DraftEntry {
    const net = new Map<string, { accountId: string; counterpartyId: string | null; net: Dec; memo: string }>();
    for (const l of input.lines) {
        const key = `${l.accountId}|${l.counterpartyId ?? ""}`;
        const g = net.get(key) ?? { accountId: l.accountId, counterpartyId: l.counterpartyId, net: ZERO, memo: l.memo };
        g.net = g.net.plus(l.debit).minus(l.credit);
        net.set(key, g);
    }
    const lines: DraftLine[] = [...net.values()]
        .map((g) => ({ ...g, net: roundMoney(g.net) }))
        .filter((g) => !g.net.isZero())
        .map((g) => (g.net.isPositive()
            ? { accountId: g.accountId, debit: g.net, credit: ZERO, memo: g.memo, counterpartyId: g.counterpartyId }
            : { accountId: g.accountId, debit: ZERO, credit: g.net.abs(), memo: g.memo, counterpartyId: g.counterpartyId }));
    const entry: DraftEntry = { kind: "OPENING", date: input.startDate, description: `Apertura ${LEDGER_LABEL[input.ledger]} · ${input.fiscalYearName}`.slice(0, 200), lines };
    assertBalanced(entry);
    return entry;
}

export const openingSourceKey = (fiscalYearId: string, ledger: Ledger) => `OPENING:${fiscalYearId}:${ledger}`;

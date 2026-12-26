import type { Prisma } from "@prisma/client";
import { VAT_CONDITION_MONOTRIBUTO_PROMOVIDO } from "../arca/catalogs";
import { roundMoney, sum, ZERO } from "../decimal";
import type { CapChoices, CAP_STATUS } from "./monotributo-cap-types";
import { NONE } from "./types";

type Dec = Prisma.Decimal;
export interface CapRow {
    supplier: string; name: string; amount: Dec; capitalGoods: boolean;
    /** Comprobante C. operation: es factura, no nota. condition: condición frente al IVA de la ficha. */
    monotributista?: { operation: boolean; condition: number | null };
}

/** Más de 23 compras o de 9 servicios en el ejercicio: recurrente (RG 4309, art. 72). */
const RECURRENT = { GOODS: 23, SERVICES: 9 }, EXEMPT = 4;

/**
 * Tope a lo comprado a monotributistas: 2 % por proveedor y 8 % entre todos, sobre el total de compras del ejercicio
 * (Ley 24.977, art. 29; decreto 1/2010, art. 43). Los bienes de uso cuentan en el total y no se recortan.
 * Lo comprado a un trabajador independiente promovido no se deduce, aunque sea recurrente (arts. 29, último párrafo, y 32).
 */
export function settleCap(rows: readonly CapRow[], choices: CapChoices) {
    const base = sum(rows.map((r) => r.amount)), one = roundMoney(base.times("0.02")), all = roundMoney(base.times("0.08"));
    let capitalGoods = ZERO;
    const list = [...Map.groupBy(rows.filter((r) => r.monotributista), (r) => r.supplier)].map(([key, own]) => {
        const choice = choices[key], operations = own.filter((r) => r.monotributista!.operation).length, condition = own[0].monotributista!.condition;
        const recurrent = key !== NONE && operations > RECURRENT[choice === "SERVICES" ? "SERVICES" : "GOODS"];
        const status: keyof typeof CAP_STATUS = choice === "NONE" ? "NONE" : !choice && condition === EXEMPT ? "EXEMPT" : condition === VAT_CONDITION_MONOTRIBUTO_PROMOVIDO ? "PROMOTED"
            : recurrent ? "RECURRENT" : !choice && key !== NONE && operations > RECURRENT.SERVICES ? "PENDING" : "CAPPED";
        const amount = sum(own.filter((r) => !r.capitalGoods).map((r) => r.amount)), applies = status === "CAPPED" || status === "PENDING" || status === "PROMOTED", limited = applies && amount.isPositive();
        if (applies) capitalGoods = capitalGoods.plus(sum(own.filter((r) => r.capitalGoods).map((r) => r.amount)));
        const allowed = limited && status !== "PROMOTED" ? (amount.greaterThan(one) ? (one.isPositive() ? one : ZERO) : amount) : ZERO;
        return { key, name: own.find((r) => r.name)?.name ?? "", operations, status, amount, limited, allowed };
    }).sort((a, b) => b.amount.comparedTo(a.amount));
    const total = sum(list.map((s) => s.allowed));
    // Si entre todos pasan el 8 %, se reparte en proporción; el acumulado evita que el redondeo corra centavos.
    let before = ZERO, given = ZERO;
    const suppliers = list.map(({ limited, allowed, amount, ...s }) => {
        let final = allowed;
        if (total.greaterThan(all)) {
            before = before.plus(allowed);
            const upTo = roundMoney(all.times(before).div(total));
            final = upTo.minus(given); given = upTo;
        }
        return { ...s, amount: amount.toFixed(2), excess: (limited ? amount.minus(final) : ZERO).toFixed(2) };
    });
    return { base: base.toFixed(2), one: one.toFixed(2), all: all.toFixed(2), suppliers, excess: sum(suppliers.map((s) => s.excess)).toFixed(2), capitalGoods: capitalGoods.toFixed(2) };
}
export type MonotributoCap = ReturnType<typeof settleCap>;

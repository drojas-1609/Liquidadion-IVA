/** Rubros habituales con la vida útil que usa el estudio (26/12/2026). Sólo se proponen: el rubro es libre. */
export const ASSET_CATEGORIES: Readonly<Record<string, number>> = {
    "Inmuebles": 50, "Terrenos": 0, "Muebles y útiles": 10, "Instalaciones": 10, "Máquinas y herramientas": 10, "Rodados": 5, "Equipos de computación": 3,
};

const plain = (s: string) => s.toLocaleLowerCase("es-AR").normalize("NFD").replace(/\p{M}/gu, "");
interface Account { id: string; label: string }

/** Cuentas del plan que corresponden a un rubro, por su nombre. Vacío: la elige el estudio. */
export function suggestAccounts(category: string, accounts: readonly Account[]) {
    const word = plain(category).split(/\s+/)[0].replace(/s$/, ""), find = (ok: (name: string) => boolean) => accounts.find((a) => ok(plain(a.label)))?.id ?? "";
    const accumulated = (n: string) => /amort|deprec/.test(n) && /acum/.test(n);
    return {
        assetAccountId: word ? find((n) => n.includes(word) && !/amort|deprec|gasto|resultado|venta|manten|alquiler|seguro|patente/.test(n)) : "",
        accumulatedAccountId: word ? find((n) => accumulated(n) && n.includes(word)) : "",
        expenseAccountId: find((n) => /amortizacion|depreciacion/.test(n) && !/acum/.test(n)),
        disposalAccountId: find((n) => n.includes("venta de bienes de uso")),
    };
}

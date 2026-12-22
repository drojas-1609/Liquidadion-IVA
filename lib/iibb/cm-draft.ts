// Importes en centavos. Coeficientes en diezmilésimos, tasas en diezmilésimos de porcentaje.
export function units(value: string, digits: number) {
    if (!new RegExp("^\\d{1,18}([.,]\\d{1," + digits + "})?$").test(value)) throw Error("Ingresá valores sin separadores de miles.");
    const [whole, part = ""] = value.split(/[.,]/);
    return BigInt(whole + part.padEnd(digits, "0"));
}
export function display(n: bigint, digits = 2) {
    const raw = n.toString().replace("-", "").padStart(digits + 1, "0");
    return (n < 0 ? "-" : "") + raw.slice(0, -digits).replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "," + raw.slice(-digits);
}
const sum = (a: bigint[]) => a.reduce((x,y) => x+y, BigInt(0));
const round = (n: bigint, d: bigint) => (n + d / BigInt(2)) / d;
export function unified(income: bigint[], expenses: bigint[]) {
    const i = sum(income), e = sum(expenses);
    if (!i || !e || income.length !== expenses.length) throw Error("Faltan ingresos o gastos computables.");
    return income.map((v,k) => round((v*e + expenses[k]*i)*BigInt(5000), i*e));
}
export function distribute(base: bigint, weights: bigint[], rates: bigint[]) {
    const scale = BigInt(10000);
    if (sum(weights) !== scale || weights.some(w => w < 0)) throw Error("Los coeficientes deben sumar 1,0000.");
    if (rates.length !== weights.length || rates.some(r => r < 0 || r > 1000000)) throw Error("Revisá las alícuotas.");
    if (base < 0) throw Error("Base negativa. Requiere revisión manual.");
    const portions = weights.map(w => base*w / scale);
    // Distribución del residuo por mayores restos, con desempate por orden de jurisdicción.
    const order = weights.map((w,k) => ({ k, rest: base*w % scale })).sort((a,b) => Number(b.rest-a.rest));
    const pending = Number(base - sum(portions));
    for (const {k} of order.slice(0,pending)) portions[k] += BigInt(1);
    return portions.map((amount,k) => ({ amount, tax: round(amount*rates[k], BigInt(1000000)) }));
}

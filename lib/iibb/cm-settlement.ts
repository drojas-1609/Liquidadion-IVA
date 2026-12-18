import { units, distribute } from "./cm-draft";

export type Group = { activity: string; article: number; place: string; amount: string };
export type Credit = { code: string; kind: string; amount: string };
export const kinds = ["RETENCION IIBB", "PERCEPCION IIBB", "SIRCREB", "SIRTAC"];
const zero = BigInt(0);

export function professional(base: bigint, place: string, office: string, codes: string[]) {
    if (!codes.includes(place) || !codes.includes(office)) throw Error("Confirmá la jurisdicción de prestación y la del estudio.");
    if (base < zero) throw Error("Honorarios negativos. Revisá las notas de crédito.");
    const service = place === office ? base : (base * BigInt(4) + BigInt(2)) / BigInt(5);
    return codes.map(c => c === place ? service : c === office ? base - service : zero);
}

export function offices(base:bigint, place:string, codes:string[], costs:bigint[]) {
    if (!codes.includes(place)) throw Error("Confirmá el lugar de prestación.");
    const total = costs.reduce((a,b)=>a+b,zero);
    if (!total || costs.length!==codes.length || costs.some(c=>c<zero)) throw Error("Ingresá los gastos del estudio por jurisdicción.");
    const service = (base*BigInt(4)+BigInt(2))/BigInt(5);
    const pool = base-service;
    const shares = costs.map(c=>c*pool/total);
    const remaining = Number(pool-shares.reduce((a,b)=>a+b,zero));
    const order = costs.map((c,i)=>({i,r:c*pool%total})).sort((a,b)=>a.r===b.r?0:a.r>b.r?-1:1);
    for(const {i} of order.slice(0,remaining)) shares[i]+=BigInt(1);
    shares[codes.indexOf(place)]+=service;
    return shares;
}

export function settlement(codes: string[], groups: Group[], credits: Credit[], read: (name:string)=>string, vat?:string[]) {
    const input = (name:string,d=2) => units(read(name).trim(),d);
    if (!groups.length || !codes.length) throw Error("Faltan ventas o jurisdicciones.");
    const bases = new Map<string,bigint[]>();
    const allocated = codes.map(()=>zero);
    let available = vat?.length===groups.length;
    groups.forEach((g,i) => {
        const amount = BigInt(g.amount);
        if (amount < zero) throw Error("Base negativa. Requiere revisión manual.");
        const allocate = (amount:bigint) => g.article === 2
            ? distribute(amount, codes.map(c=>input("cu"+c,4)), codes.map(()=>zero)).map(r=>r.amount)
            : g.article === 10
            ? read("office")==="multi" ? offices(amount,read("place"+i),codes,codes.map(c=>input("cost"+c)))
                : professional(amount,read("place"+i),read("office"),codes)
            : codes.map(c=>input("manual"+i+"-"+c));
        const split = allocate(amount);
        if (available && vat) {
            const signed = BigInt(vat[i]);
            const absolute = signed<zero ? -signed : signed;
            if (g.article===2 || g.article===10) {
                allocate(absolute).forEach((v,j)=>allocated[j]+=signed<zero?-v:v);
            } else if (amount) {
                // Manual: prorrateo acumulado, sin perder centavos.
                let base=zero, prior=zero;
                split.forEach((v,j)=>{
                    base+=v;
                    const next=(base*absolute+amount/BigInt(2))/amount;
                    allocated[j]+=signed<zero?prior-next:next-prior;
                    prior=next;
                });
            } else if(signed) available=false;
        }
        if (split.reduce((a,b)=>a+b,zero) !== amount) throw Error("La distribución manual debe coincidir con la base del artículo " + g.article);
        const previous = bases.get(g.activity);
        bases.set(g.activity, split.map((b,j)=>b+(previous?.[j] ?? zero)));
    });
    if (credits.some(t=>!codes.includes(t.code)||!kinds.includes(t.kind))) throw Error("Hay deducciones pendientes de clasificación.");
    return codes.map((code,j)=>{
        let tax = zero;
        const detail = Array.from(bases, ([activity, values])=>{
            const base = values[j];
            const rate = base === zero ? zero : input("rate"+activity+"-"+code,6);
            if (rate > 100000000) throw Error("Alícuota mayor al 100 %.");
            const amount = (base*rate + BigInt(50000000))/BigInt(100000000);
            tax += amount;
            return {activity,base,amount};
        });
        const deductions = credits.filter(t=>t.code===code).reduce((s,t)=>s+BigInt(t.amount),zero);
        const balance = tax + input("debit"+code) - deductions - input("prior"+code) - input("payment"+code);
        return {...(available?{vat:allocated[j]}:{}),code,detail,tax,deductions,payable: balance>zero ? balance : zero, favor: balance<zero ? -balance : zero};
    });
}

import type {BankMovement,FinancialAccount,TaxRecord} from "@prisma/client";

type Movement=Pick<BankMovement,"id"|"date"|"originDate"|"description"|"amount"|"financialAccountId"|"usdAmount"> & {
    financialAccount:Pick<FinancialAccount,"kind"|"label"|"currency">
};
type Deduction=Pick<TaxRecord,"id"|"type"|"date"|"amount"|"invoiceId"|"importSource"|"review"|"agentCuit"|"evidence">;

export function statementMatches(taxes:Deduction[],movements:Movement[]){
    const matches=new Map<string,Movement>();
    const options=new Map<string,Movement[]>();
    const used=new Map<string,number>();
    const reserved=new Set(taxes.flatMap(t=>t.evidence?.match(/MOV#([a-z0-9]+)/)?.[1]??[]));
    const byAmount=new Map<string,Movement[]>();
    for(const m of movements){
        const label=m.description.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase();
        if(m.financialAccount.currency==="USD"||m.usdAmount?.abs().gt(0)||reserved.has(m.id))continue;
        if(!/\b(?:I\.?I\.?B\.?B|ING(?:RESOS)?\.? BRUTOS)\b/.test(label)||
           !/\bPERC(?:EP(?:CION(?:ES)?)?)?\b/.test(label)||/SIRCREB|SIRTAC/.test(label))continue;
        const key=m.amount.neg().toFixed(2);
        const group=byAmount.get(key)??[];
        group.push(m);
        byAmount.set(key,group);
    }
    for(const t of taxes){
        if(t.importSource?.startsWith("MOV#")||t.type!=="PERCEPCION IIBB"||t.invoiceId||!t.importSource||t.review==="REJECTED"||t.evidence)continue;
        const candidates=(byAmount.get(t.amount.toFixed(2))??[]).filter(m=>{
            const cuit=m.description.match(/\b\d{2}-?\d{8}-?\d\b/)?.[0].replace(/-/g,"");
            if(cuit&&cuit!==t.agentCuit)return false;
            return [m.date,m.originDate].some(d=>d?.getTime()===t.date.getTime());
        });
        options.set(t.id,candidates);
        for(const m of candidates)used.set(m.id,(used.get(m.id)??0)+1);
    }
    for(const [id,list] of options)if(list.length===1&&used.get(list[0].id)===1)matches.set(id,list[0]);
    return matches;
}

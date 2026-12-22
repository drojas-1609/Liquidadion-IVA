import {expect,it} from "vitest";
import {convertUsd} from "@/lib/bank-statements/usd";
import {buildStatementEntry} from "@/lib/bank-statements/entry";
const data={month:"2026-10",opening:"150000",usdOpening:"100",usdClosing:"125",rate:"1600",
    text:"1/10/2026\tCobro\t50\t1510\tA\n2026-10-08;Pago;-25,00;1520;B"};
it("convierte al TC de cada operación y reconstruye el saldo de cierre en ARS",()=>{
    const x=convertUsd(data);
    expect(x.closing.toFixed(2)).toBe("200000.00");
    expect(x.difference.toFixed(2)).toBe("12500.00");
    expect(x.rows.map(r=>r.amount.toString())).toEqual(["75500","-38000"]);
    const draft=buildStatementEntry({year:2026,month:10,label:"USD",idcbPercent:0,describe:id=>id,
        accounts:{financialAccountId:"bank",transitAccountId:"transit",suspenseAccountId:"pending",idcbExpenseAccountId:null,idcbComputableAccountId:null},
        movements:[...x.rows,{amount:x.difference}].map((r,i)=>({amount:r.amount,status:"CONFIRMED",target:"ACCOUNT",accountId:["in","out","gain"][i],counterpartyId:null}))});
    expect(draft?.lines.find(l=>l.accountId==="bank")?.debit.toFixed(2)).toBe("50000.00");
    expect(draft?.lines.find(l=>l.accountId==="gain")?.credit.toFixed(2)).toBe("12500.00");
});
it("valúa meses sin movimientos y diferencias negativas",()=>{
    expect(convertUsd({...data,usdClosing:"100",rate:"1400",text:""}).difference.toString()).toBe("-10000");
});
it("redondea por operación y conserva cuatro decimales en el tipo de cambio",()=>{
    const r=convertUsd({...data,usdClosing:"101",text:"01/10/2026;Cobro;1;1234,0050"});
    expect(r.rows[0].amount.toFixed(2)).toBe("1234.01");
});
it("rechaza cotizaciones inválidas, fechas fuera de mes, referencias repetidas y saldos que no cierran",()=>{
    for(const patch of [{rate:"0"},{rate:"1.12345"},{usdClosing:"10"},{text:data.text.replace("1/10","1/09")},{text:data.text.replace(";B",";A")},{text:data.text.replace("1510","")}])
        expect(()=>convertUsd({...data,...patch})).toThrow();
});

import {usdStatement} from "@/lib/bank-statements/usd-service";
import {vi} from "vitest";
import type {Prisma} from "@prisma/client";
it("confirma la vista revisada una sola vez y no acepta cambios de cotización",async()=>{
    const statement=vi.fn().mockResolvedValue({id:"s"});
    const moves=vi.fn();
    const lookup=vi.fn().mockResolvedValue(null);
    const tx={financialAccount:{findFirst:async()=>({label:"Test",chartAccountCode:"1.01.02.02"})},
        bankStatement:{findFirst:lookup,count:async()=>0,create:statement},bankMovement:{createMany:moves},auditLog:{create:vi.fn()}} as unknown as Prisma.TransactionClient;
    const scope={organizationId:"o",clientId:"c",profileId:"p"};
    const input={...data,financialAccountId:"a",mode:"usdPreview"};
    const preview=await usdStatement(tx,scope,input);
    expect(statement).not.toHaveBeenCalled();
    const confirm={...input,mode:"usdConfirm",token:preview.token};
    await expect(usdStatement(tx,scope,{...confirm,rate:"1650"})).rejects.toThrow(/vista previa/);
    expect(await usdStatement(tx,scope,confirm)).toEqual({saved:true,statementId:"s",bank:"Test"});
    expect(moves.mock.calls[0][0].data[0].usdAmount.toString()).toBe("50");
    lookup.mockResolvedValueOnce({sha256:preview.token});
    expect(await usdStatement(tx,scope,confirm)).toEqual({already:true});
    expect(statement).toHaveBeenCalledTimes(1);
});

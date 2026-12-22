import {units} from "./iibb/cm-draft";

export function monthlyPaper(grid:unknown[][],cuit:string,period:string){
    const digits=(s:unknown)=>String(s).replace(/[- ]/g,"");
    if(!/^\d{11}$/.test(digits(cuit))||digits(grid[5]?.[1])!==digits(cuit))throw Error("El CUIT del papel no coincide con la ficha.");
    const [m,y]=period.split("/");
    if(grid[6]?.[1]!=="01/"+period||grid[7]?.[1]!==new Date(Date.UTC(Number(y),Number(m),0)).getUTCDate()+"/"+period)throw Error("El período no coincide.");
    const headers=["Actividad","Regimen","Total Ventas","Coeficiente","Base Imp.","Alicuota","Imp. Det.","Saldo Favor","Retenciones","Percepciones","SIRCREB","Percep Adua","Créditos","Saldo"];
    if(headers.some((h,i)=>grid[9]?.[i]!==h))throw Error("Revisá las columnas de SIFERE_WEB_DDJJ.");
    const cents=(v:unknown)=>{
        if(typeof v!=="number"||!Number.isFinite(v))throw Error("Importe faltante.");
        return units(String(Math.abs(v)),2)*BigInt(v<0?-1:1);
    };
    const result:{code:string;base:bigint;tax:bigint;bank:bigint;balance:bigint;computed:bigint;count:number}[]=[];
    for(const r of grid.slice(10)){
        if(!r.some(v=>v!=null&&v!==""))continue;
        const code=/^(90[1-9]|91\d|92[0-4]) - /.exec(String(r[0]))?.[1];
        if(code){
            if(result.some(x=>x.code===code))throw Error("Jurisdicción repetida.");
            result.push({code,base:BigInt(0),tax:cents(r[6]),bank:cents(r[10]),balance:cents(r[13]),computed:BigInt(0),count:0});
        }else{
            const last=result.at(-1);
            if(!last||!/^\d{1,6}$/.test(String(r[0])))throw Error("Fila de actividad no reconocida.");
            last.base+=cents(r[4]);last.computed+=cents(r[6]);last.count++;
        }
    }
    if(!result.length||result.some(x=>!x.count||x.computed!==x.tax))throw Error("Detalle incompleto o impuesto sin conciliar.");
    return result;
}

export const institutions:Record<string,string>={
    GALICIA:"Banco Galicia", HIPOTECARIO:"Banco Hipotecario", SANTA_CRUZ:"Banco Santa Cruz", PATAGONIA:"Banco Patagonia",
    BNA:"Banco Nación", SANTANDER:"Santander", OTHER_BANK:"Otro banco",
    MERCADOPAGO:"Mercado Pago", OTHER_WALLET:"Otra billetera"
};
export const types:Record<string,string>={CA:"Caja de ahorro",CC:"Cuenta corriente",WALLET:"Billetera virtual"};
export const wallet=(format:string)=>format==="MERCADOPAGO"||format==="OTHER_WALLET";

export function validKey(key:string){
    if(!/^\d{22}$/.test(key)||/^0+$/.test(key))return false;
    const check=(start:number,weights:string)=>[...weights].reduce((n,w,i)=>n+Number(w)*Number(key[start+i]),0)%10===0;
    return check(0,"71397131")&&check(8,"39713971397131");
}
export function linkFields(body:Record<string,unknown>){
    const field=(k:string)=>typeof body[k]==="string"?body[k].trim():"";
    const format=field("format"),accountType=field("accountType"),currency=field("currency");
    const label=field("label"),chartAccountCode=field("chartAccountCode"),bankKey=field("bankKey").replace(/[ -]/g,"");
    if(!Object.hasOwn(institutions,format)||!label||label.length>80)throw Error("Revisá la entidad y el nombre de la cuenta.");
    const kind=wallet(format)?"WALLET":"BANK";
    if(kind==="BANK"?!["CA","CC"].includes(accountType):accountType!=="WALLET")throw Error("Seleccioná el tipo de cuenta.");
    if(!["ARS","USD"].includes(currency))throw Error("Seleccioná pesos o dólares.");
    if(!validKey(bankKey))throw Error("Revisá los 22 dígitos del CBU o CVU y sus verificadores.");
    if(!chartAccountCode.startsWith("1.01."))throw Error("Seleccioná una cuenta de Caja y Bancos.");
    const short=field("extractRef");
    if(short&&!["GALICIA","HIPOTECARIO","PATAGONIA"].includes(format))throw Error("Esta entidad se identifica por CBU o CVU completo.");
    if(short&&!/^\d{4,21}$/.test(short))throw Error("Revisá el número que identifica el extracto.");
    if(format==="HIPOTECARIO"&&accountType==="CA"&&!/^\d{4}$/.test(short)&&currency==="ARS"&&!field("id"))
        throw Error("Para vincular el Excel de caja de ahorro del Hipotecario indicá los últimos cuatro dígitos del número de cuenta.");
    return {format,kind,label,accountType,currency,bankKey,chartAccountCode,accountRef:short||bankKey};
}

type Registration={iibbRegistration:string|null;jurisdictions:{jurisdictionCode:string}[]};
export function iibbDestination(client:Registration|null){
    if(client?.iibbRegistration==="CONVENIO_MULTILATERAL")return "SIFERE";
    if(client?.iibbRegistration!=="LOCAL"||client.jurisdictions.length!==1)return null;
    const code=client.jurisdictions[0].jurisdictionCode;
    return code==="920"?"F5680":code==="901"?"ESICOL":null;
}

type Example = { workNote:string|null; iibbActivityCode:string|null };
export function concepts(note:string|null) {
    const detail=note?.match(/^Dero Gestión · CAE \d{14} · Revisar actividad · (.+)$/u)?.[1];
    if(!detail)return null;
    const keys=detail.split(" · ").map(part=>part.normalize("NFD").replace(/[\u0300-\u036f]/g,"")
        .toLowerCase().replace(/\b(?:0?[1-9]|1[0-2])[/-]20\d\d\b/g," ").replace(/\s+/g," ").trim());
    return {detail,keys:keys.filter(k=>/[a-z]{3}/.test(k))};
}

// Sólo ventas marcadas para revisión y luego asignadas por el estudio.
// No usar una factura mixta para inferir el tratamiento de cada servicio aislado.
export function learnConcepts(history:Example[],allowed:string[]){
    const rules=new Map<string,Set<string>>();
    for(const item of history){
        const parsed=concepts(item.workNote);
        if(!parsed?.keys.length || !item.iibbActivityCode)continue;
        const key=JSON.stringify(parsed.keys);
        const codes=rules.get(key)??new Set<string>();
        codes.add(item.iibbActivityCode);
        rules.set(key,codes);
    }
    return (note:string|null)=>{
        const parsed=concepts(note);
        if(!parsed?.keys.length)return null;
        const direct=rules.get(JSON.stringify(parsed.keys));
        const parts=parsed.keys.map(k=>rules.get(JSON.stringify([k])));
        const known=new Set([...(direct??[]),...parts.flatMap(s=>[...(s??[])])]);
        const [code]=known;
        const suggestion=(direct||parts.every(Boolean))&&known.size===1&&allowed.includes(code)?code:null;
        return {detail:parsed.detail,suggestion,conflict:known.size>1};
    };
}

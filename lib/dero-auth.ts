import {createHmac,timingSafeEqual} from "node:crypto";
export function deroSignature(headers:Headers,body:string,now=Date.now()){
    const key=process.env.DERO_SALES_KEY??"",ts=headers.get("x-dero-time")??"",sig=headers.get("x-dero-signature")??"";
    if(!/^[a-f0-9]{64}$/i.test(key)||!/^\d{10}$/.test(ts)||Math.abs(now-Number(ts)*1000)>120000||!/^[a-f0-9]{64}$/.test(sig))return false;
    return timingSafeEqual(createHmac("sha256",Buffer.from(key,"hex")).update(ts+"."+body).digest(),Buffer.from(sig,"hex"));
}
export async function deroBody(request:Request){
    if(request.method!=="POST"||!request.body||request.headers.get("content-type")!=="application/json")return null;
    const reader=request.body.getReader(),chunks:Uint8Array[]=[];
    let size=0;
    while(true){
        const {done,value}=await reader.read();
        if(done)break;
        if((size+=value.length)>8192){await reader.cancel();return null;}
        chunks.push(value);
    }
    const raw=Buffer.concat(chunks).toString("utf8");
    return deroSignature(request.headers,raw)?raw:null;
}

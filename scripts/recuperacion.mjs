// Node 22+. Mantener fuera del servidor web y del proceso de build.
import {spawnSync} from "node:child_process";
import {readFileSync,writeFileSync,realpathSync} from "node:fs";
import {createCipheriv,createDecipheriv,randomBytes,scryptSync,hkdfSync} from "node:crypto";
import {gunzipSync} from "node:zlib";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
process.umask(0o077);
const requireOk=ok=>{if(!ok)throw Error("No se pudo validar el respaldo, las claves o el destino.")};
const derive=(pass,salt)=>scryptSync(pass,salt,32,{N:131072,r:8,p:1,maxmem:256*1024*1024});
export function seal(data,pass){
    requireOk(pass.length>=20);
    const salt=randomBytes(16),iv=randomBytes(12);
    const c=createCipheriv("aes-256-gcm",derive(pass,salt),iv);
    const body=Buffer.concat([c.update(data),c.final()]);
    return Buffer.concat([Buffer.from("DRK1"),salt,iv,c.getAuthTag(),body]);
}
export function open(data,pass,weekly=false){
    requireOk(data.subarray(0,4).toString()===(weekly?"DRV1":"DRK1"));
    const salt=data.subarray(4,20);
    const key=weekly?hkdfSync("sha256",Buffer.from(pass,"hex"),salt,"dero/weekly/v1",32):derive(pass,salt);
    const d=createDecipheriv("aes-256-gcm",key,data.subarray(20,32));
    d.setAuthTag(data.subarray(32,48));
    const raw=Buffer.concat([d.update(data.subarray(48)),d.final()]);
    return weekly?gunzipSync(raw):raw;
}
function pg(tool,args,input){
    const env={PATH:process.env.PATH,HOME:process.env.HOME};
    for(const name of ["PGHOST","PGPORT","PGUSER","PGDATABASE","PGSSLMODE","PGSSLROOTCERT","PGPASSFILE"])
        if(process.env[name])env[name]=process.env[name];
    const r=spawnSync(tool,args,{env,input,maxBuffer:512*1024*1024});
    if(r.status!==0)throw Error("Falló "+tool+". Revisá versión, conexión y permisos.");
    return r.stdout;
}
function verify(dump){
    const toc=pg("pg_restore",["--list"],dump).toString();
    for(const table of ["_prisma_migrations","Organization","Client","Invoice","TaxRecord","InvoicePayment"])
        requireOk(toc.includes(" TABLE public "+table+" ")&&toc.includes(" TABLE DATA public "+table+" "));
    requireOk(toc.includes(" TRIGGER public TaxRecord reset_tax_review "));
}
function save(path,data){
    writeFileSync(path,data,{mode:0o600,flag:"wx"});
    requireOk(readFileSync(path).equals(data));
}
function main(){
    const [op,path,extra,out]=process.argv.slice(2);
    const pass=process.env.DERO_RECOVERY_PASSWORD;
    requireOk(pass&&path&&pass.length>=20);
    if(op==="crear"){
        const keys={};
        for(const name of ["DRIVE_TOKEN_KEY","ARCA_CLIENT_CREDENTIAL_KEY"]){
            const key=process.env[name];requireOk(/^[a-f0-9]{64}$/i.test(key??""));keys[name]=key;
        }
        requireOk(process.env.PGHOST&&process.env.PGDATABASE&&process.env.PGUSER&&["verify-ca","verify-full"].includes(process.env.PGSSLMODE));
        const dump=pg("pg_dump",["--no-password","--format=custom","--schema=public","--strict-names"]);
        verify(dump);
        const raw=Buffer.from(JSON.stringify({created:new Date(),keys,dump:dump.toString("base64")}));
        const encrypted=seal(raw,pass);
        requireOk(open(encrypted,pass).equals(raw));
        save(path,encrypted);
        return;
    }
    const {dump,keys}=JSON.parse(open(readFileSync(path),pass).toString());
    const data=Buffer.from(dump,"base64");
    verify(data);
    if(op==="verificar")return;
    if(op==="semanal"){
        save(out,open(readFileSync(extra),keys.DRIVE_TOKEN_KEY,true));return;
    }
    if(op==="claves-locales"){
        requireOk(extra&&resolve(extra).startsWith(realpathSync(process.env.HOME)+"/.dero/")&&realpathSync(resolve(extra,".."))===realpathSync(process.env.HOME)+"/.dero");
        save(extra,Buffer.from(Object.entries(keys).map(([k,v])=>k+"="+v).join("\n")+"\n"));return;
    }
    // Sólo ensayo en una base local desechable, sin DROP ni --clean.
    requireOk(op==="ensayar"&&process.env.PGHOST==="127.0.0.1"&&/^dero_ensayo_[a-z0-9_]+$/.test(process.env.PGDATABASE??""));
    const count=pg("psql",["-X","-w","-Atc","select count(*) from pg_class where relnamespace='public'::regnamespace"]).toString().trim();
    requireOk(count==="0");
    pg("pg_restore",["--no-password","--single-transaction","--no-owner","--dbname",process.env.PGDATABASE],data);
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
    try{main();console.log("Operación completada y verificada.");}
    catch{console.error("No se completó la operación. Revisá el archivo, las claves, el destino y las herramientas PostgreSQL.");process.exitCode=1;}
}

import test from "node:test";
import assert from "node:assert/strict";
import {seal,open} from "./recuperacion.mjs";
test("sobre de recuperación",()=>{
 const pass="prueba-sintetica-de-archivo";
 const data=Buffer.from("datos de prueba");
 const enc=seal(data,pass);
 assert.deepEqual(open(enc,pass),data);
 assert.throws(()=>open(enc,pass+"x"));
 enc[49]^=1;
 assert.throws(()=>open(enc,pass));
 assert.throws(()=>seal(data,"corta"));
});

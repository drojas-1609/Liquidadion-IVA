import {expect,it} from "vitest";
import {matchesConsulta} from "../lib/iibb-import/formats";
import {buildIibbImportPreview} from "../lib/iibb-import/service";

const account="0".repeat(22);
const prefix="92020-00000000-02026/10"+account+"CAP";
const line=prefix+"00000012,34";
const run=(s:string)=>buildIibbImportPreview(Buffer.from(s),{year:2026,month:10},new Map(),"p");

it("lee Consultas por jurisdicción y conserva movimientos iguales",()=>{
    const p=run([line,line,line.replace("920","901").replace("CAP","CCP")].join("\r\n"));
    expect(p.format).toBe("SIFERE_CONSULTAS");
    expect(p.counts.OK).toBe(3);
    expect(p.importableTotal).toBe("37.02");
    expect(p.rows.map(r=>r.jurisdictionCode)).toEqual(["920","920","901"]);
    expect(p.rows[0].identity).not.toBe(p.rows[1].identity);
    expect(p.rows[0].type).toBe("SIRCREB");
    expect(p.rows[0].date).toBe("2026-10-31");
});
it("comparte identidad con ambos formatos bancarios previos",()=>{
    const id=run(line).rows[0].identity;
    expect(run("04"+prefix+"000000000012.34").rows[0].identity).toBe(id);
    expect(run("202610"+account+"000000000012,34").rows[0].identity).toBe(id);
});
it("controla fila, período y nombre de descarga",()=>{
    expect(run(line.replace("/10","/11")).counts.REVIEW).toBe(1);
    expect(run(line.replace(",",".")).fileErrors.length).toBe(1);
    expect(run(line.replace("CAP","XXX")).fileErrors.length).toBe(1);
    const name="retencionesExport_20000000000_202610 (1).txt";
    expect(matchesConsulta(name,"20-00000000-0",2026,10)).toBe(true);
    expect(matchesConsulta(name,"20000000001",2026,10)).toBe(false);
    expect(matchesConsulta(name,"20000000000",2026,11)).toBe(false);
});

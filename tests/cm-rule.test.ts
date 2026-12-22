import { expect, it } from "vitest";
import { emptyRule, parseRule, regime, resolveCm } from "../lib/iibb/cm-rule";

it("resuelve jurisdicción y artículo de forma independiente", () => {
    const pos = { jurisdiction: "920", article: 10 };
    expect(resolveCm({ jurisdiction: "901", article: null }, pos, "902", null)).toEqual({ jurisdiction: "901", article: 10, source: "Manual" });
    expect(resolveCm(emptyRule, pos, "901", null).jurisdiction).toBe("920");
    expect(resolveCm(emptyRule, emptyRule, "901", "920").source).toBe("Ficha");
    expect(resolveCm(emptyRule, emptyRule, null, "920").source).toBe("Sede sugerida");
    expect(resolveCm(emptyRule, emptyRule, null, null).article).toBeNull();
});
it("valida reglas y permite quitar excepciones", () => {
    const input = { ...emptyRule, target: "pv:5" };
    expect(parseRule(input)).toEqual(input);
    for (const change of [{ jurisdiction: "925" }, { article: 2.1 }, { article: 15 }, { target: "pv:-1" }, { target: "inv:" }])
        expect(parseRule({ ...input, ...change })).toBeNull();
    expect([2, 6, 10, 13, 14].map(regime)).toEqual(["General","Especial","Especial","Especial","General"]);
});
it("art. 10 nunca presume prestación por domicilio ni sede, incluso si proviene del PDV habitual",()=>{
    const art={jurisdiction:null,article:10};
    for(const r of [resolveCm(art,emptyRule,"901","920"),resolveCm(emptyRule,art,"901","920"),resolveCm(emptyRule,emptyRule,"901","920",null,10)]){
        expect(r).toEqual({article:10,jurisdiction:null,source:"Pendiente"});
    }
    expect(resolveCm(emptyRule,emptyRule,"901","901","920",10).jurisdiction).toBe("920");
    expect(resolveCm({jurisdiction:"901",article:null},emptyRule,null,null,"920",10).jurisdiction).toBe("901");
    expect(resolveCm({jurisdiction:null,article:2},art,"901","920").jurisdiction).toBe("901");
});

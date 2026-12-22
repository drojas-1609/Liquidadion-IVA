import { it, expect } from "vitest";
import { parsePoint, pointsAt } from "../lib/iibb/cm-point";
import { emptyRule, resolveCm } from "../lib/iibb/cm-rule";
import { display, distribute, unified, units } from "../lib/iibb/cm-draft";

it("vigencias inclusivas y baja temporal", () => {
    const p = { pointOfSale: 9, since: 202610, until: null, jurisdiction: "920" };
    const history = [{ ...p, since: 202611, until: 202612, jurisdiction: null }, p];
    expect([202609,202610,202611,202612,202701].map(m => pointsAt(history,m).get(9))).toEqual([undefined,"920",null,null,"920"]);
    expect(parsePoint(p)).toEqual(p);
    for (const change of [{since:202613},{until:202609},{pointOfSale:0},{jurisdiction:"900"}])
        expect(parsePoint({...p,...change})).toBeNull();
});
it("prioriza comprobante y regla mensual sobre el vínculo habitual", () => {
    const pos = { jurisdiction:"902", article:2 };
    expect(resolveCm(emptyRule,emptyRule,"901",null,"920").jurisdiction).toBe("920");
    expect(resolveCm(emptyRule,pos,"901",null,"920").jurisdiction).toBe("902");
    expect(resolveCm({...pos,jurisdiction:"919"},pos,"901",null,"920").jurisdiction).toBe("919");
});
it("promedia participaciones y conserva centavos", () => {
    const w = unified([3,1].map(BigInt),[1,3].map(BigInt));
    expect(w).toEqual([5000,5000].map(BigInt));
    const result = distribute(units("100,01",2), w, [30000,40000].map(BigInt));
    expect(result.map(r=>display(r.amount))).toEqual(["50,01","50,00"]);
    expect(result.map(r=>display(r.tax))).toEqual(["1,50","2,00"]);
    expect(()=>distribute(BigInt(1),[BigInt(9999)],[BigInt(0)])).toThrow();
    expect(()=>units("1.234,00",2)).toThrow();
});

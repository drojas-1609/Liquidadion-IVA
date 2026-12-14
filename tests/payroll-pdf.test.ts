import { describe, expect, it } from "vitest";
import { parseF931 } from "@/lib/payroll/f931-pdf";
import { annexICredit, buildF931Entry, totals } from "@/lib/accounting/journal";

const form = `C.U.I.T. 20-00000000-1 Mes - Año Orig. (0) - Rect. (1/9): 1 08/2026
931 Suma de Rem. 10: 100.000,00
a3 - Aportes S.S. a pagar 100,00 a3 -Aportes O.S. a pagar 50,00
Detracción art. 23 Ley 27.541 1.800,00
Subtotal contribuciones S.S. 16.200,00 Subtotal contribuciones O.S. 250,00
L.R.T. total a pagar 300,00 S.C.V.O. a Pagar: 30,00
VIII - MONTOS QUE SE INGRESAN
301 - Aportes 100,00 302 - Aportes 50,00
351 - Contribuciones 16.200,00 352 - Contribuciones 250,00
360 - RENATRE 0,00 312 - L.R.T. 300,00
028 - Seguro 30,00 270 - Vales 0,00 935 - UATRE 0,00 Forma de Pago: Efectivo`;

describe("F.931 PDF", () => {
    it("identifica rectificativa, importe a ingresar y Rem. 10 íntegra", () => {
        const f = parseF931(form);
        expect([f.period, f.revision, f.cuit]).toEqual(["08/2026","1","20000000001"]);
        expect(f.base.toString()).toBe("100000");
        expect(f.employer.toString()).toBe("16780");
        expect(f.total.toString()).toBe("16930");
        expect(parseF931(form.replace("1.800,00","0,00")).base.toString()).toBe("100000");
    });
    it("coincide con el LID sin descontar nuevamente el art. 23", () => {
        const f = parseF931(form.replace("100.000,00","2.239.494,48"));
        expect(annexICredit(f.base, "7.30").toFixed(2)).toBe("163483.10");
    });
    it.each(["0","7.30"])("cuadra sin duplicar aportes con tasa %s", rate=>{
        const f = parseF931(form);
        const credit = annexICredit(f.base,rate);
        const {lines} = buildF931Entry({details:f.lines, employerContributions:f.employer, month:8,year:2026,credit});
        const byRole = (role: string) => totals(lines.filter(l=>l.role===role));
        expect(byRole("SOCIAL_SECURITY_PAYABLE").credit.toString()).toBe("16930");
        expect(byRole("SALARIES_PAYABLE").debit.toString()).toBe("150");
        expect(byRole("SOCIAL_SECURITY_EXPENSE").debit.toString()).toBe("16780");
        expect(byRole("VAT_CREDIT").debit.eq(credit)).toBe(true);
        expect(totals(lines).debit.eq(totals(lines).credit)).toBe(true);
    });
    it.each([form+form, form.replace("028 -","999 -"), form.replace("Aportes 100,00","Aportes 99,00"),""])("bloquea formularios inconsistentes",input=> {
        expect(()=>parseF931(input)).toThrow();
    });
});

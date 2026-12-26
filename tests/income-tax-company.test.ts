import { describe, expect, it } from "vitest";
import { COMPANY_SCALE, computeCompany, defaultExposure, parseCompanyData, type CompanyInput } from "@/lib/income-tax/company";
import { planAdvances } from "@/lib/income-tax/company-advances";
import { addMonths, EMPTY_COMPANY, isBankTax, looksLikeCar, type CompanyData } from "@/lib/income-tax/company-types";

/** Datos sintéticos. Índices: 100 % en 36 meses y 25 % en el año, para controlar a mano. */
const input = (over: Partial<CompanyInput> = {}): CompanyInput => ({
    startDate: "2026-01-01", endDate: "2026-12-31", simple: false,
    adjusted: { preTax: "1000000.00", tax: "0.00" }, historic: { preTax: "1000000.00" }, opening: [],
    indexes: { "2023-12": "100", "2025-12": "160", "2026-06": "160", "2026-12": "200" }, partners: [], bankTax: { expense: "0.00", asset: "0.00" }, ...over,
});
const run = (i: Partial<CompanyInput> = {}, d: Partial<CompanyData> = {}) => computeCompany(input(i), { ...EMPTY_COMPANY, ...d });
const step = (r: ReturnType<typeof run>, label: string) => r.steps.find((s) => s.label.startsWith(label))?.amount;

describe("Ganancias de sociedades", () => {
    it("la escala de cada año es continua entre tramos", () => {
        for (const rows of Object.values(COMPANY_SCALE)) for (let i = 1; i < rows.length; i++) {
            const [from, fixed] = rows[i].map(Number), [f0, x0, r0] = rows[i - 1].map(Number);
            expect(Math.abs(x0 + (from - f0) * r0 / 100 - fixed)).toBeLessThan(0.02);
        }
    });
    it("saca el impuesto registrado y el ajuste por inflación contable", () => {
        const r = run({ adjusted: { preTax: "700000.00", tax: "150000.00" }, historic: { preTax: "1000000.00" } });
        expect(step(r, "Resultado del ejercicio")).toBe("550000.00");
        expect(step(r, "Se saca el ajuste")).toBe("300000.00");
        expect(r.result).toBe("1000000.00");
        expect(r.tax).toBe("250000.00");
    });
    it("usa la escala del año de inicio y su segundo tramo", () => {
        const big = { preTax: "233514185.74" };
        expect(run({ adjusted: { ...big, tax: "0" }, historic: big }).tax).toBe("63378546.43");
        expect(run({ startDate: "2025-07-01", endDate: "2026-06-30", adjusted: { ...big, tax: "0" }, historic: big }).tax).toBe("64970276.96");
        const old = run({ startDate: "2020-01-01" });
        expect(old.tax).toBeNull();
        expect(old.notes.join()).toContain("no tiene la escala");
    });
    describe("ajuste por inflación impositivo", () => {
        const opening = [
            { id: "caja", code: "1", name: "Caja", group: "CASH_BANKS" as const, related: false, amount: "500000.00" },
            { id: "auto", code: "2", name: "Rodados", group: "FIXED_ASSETS" as const, related: false, amount: "900000.00" },
            { id: "prov", code: "3", name: "Proveedores", group: "TRADE_PAYABLES" as const, related: false, amount: "-100000.00" },
        ];
        const above = { "2023-12": "90", "2025-12": "160", "2026-06": "160", "2026-12": "200" };
        it("no corresponde con el 100 % justo o menos", () => expect(run({ opening }).inflation.applies).toBe(false));
        it("estático: más activo que pasivo expuesto da pérdida", () => {
            const r = run({ opening, indexes: above });
            expect(r.inflation.exposed).toBe("400000.00");
            expect(step(r, "Ajuste por inflación impositivo: estático")).toBe("-100000.00");
            expect(r.result).toBe("900000.00");
        });
        it("respeta lo que cambió el estudio y suma los bienes vendidos", () => {
            const r = run({ opening, indexes: above }, { exposed: { caja: false }, soldAssets: "20000.00" });
            expect(step(r, "Ajuste por inflación impositivo: estático")).toBe("20000.00");
        });
        it("dinámico: las compras suman, los aportes restan", () => {
            const r = run({ indexes: above }, { movements: [{ kind: "PURCHASE", month: "2026-06", amount: "80000.00", note: "" }, { kind: "CONTRIBUTION", month: "2026-06", amount: "40000.00", note: "" }, { kind: "DIVIDEND", month: "2026-12", amount: "999.00", note: "" }] });
            expect(step(r, "Ajuste por inflación impositivo: dinámico")).toBe("10000.00");
        });
        it("sin índices o sin apertura, avisa y no inventa", () => {
            expect(run({ indexes: {} }).inflation.applies).toBeNull();
            expect(run({ indexes: above, opening: null }).notes.join()).toContain("no tiene apertura histórica");
        });
        it("propone qué cuentas se computan", () => {
            expect(defaultExposure({ group: "TAX_CREDITS", name: "Anticipos de Ganancias", related: false })).toEqual({ exposed: false, review: true });
            expect(defaultExposure({ group: "TAX_CREDITS", name: "IVA saldo técnico", related: false })).toEqual({ exposed: true, review: false });
            expect(defaultExposure({ group: "OTHER_PAYABLES", name: "Socio", related: true }).review).toBe(true);
            for (const [group, name] of [["TAX_PAYABLES", "Impuesto a las ganancias a pagar"], ["TAX_CREDITS", "Crédito fiscal Ley 25413"], ["INVESTMENTS", "Fondo Común de Inversión"]] as const) expect(defaultExposure({ group, name, related: false }), name).toEqual({ exposed: false, review: true });
            expect(defaultExposure({ group: "TAX_PAYABLES", name: "IVA a pagar", related: false })).toEqual({ exposed: true, review: false });
            expect(defaultExposure({ group: "INVESTMENTS", name: "Plazo fijo", related: false })).toEqual({ exposed: true, review: true });
            expect(defaultExposure({ group: "OTHER_PAYABLES", name: "Provisión honorarios Directores", related: false })).toEqual({ exposed: true, review: true });
        });
    });
    it("honorarios: el tope y el impuesto cierran entre sí", () => {
        // T = 0,25 × (1.600.000 − H) y H = 0,25 × (1.600.000 − T)  →  H = T = 320.000. Los 600.000 ya eran gasto en el balance.
        const r = run({}, { directors: { amount: "600000.00", people: 2, booked: true } });
        expect(step(r, "Honorarios")).toBe("280000.00");
        expect(r.tax).toBe("320000.00");
        // Da lo mismo que estén o no registrados: la utilidad antes de honorarios es la misma.
        const unbooked = run({ adjusted: { preTax: "1600000.00", tax: "0" }, historic: { preTax: "1600000.00" } }, { directors: { amount: "600000.00", people: 2, booked: false } });
        expect(step(unbooked, "Honorarios")).toBe("-320000.00");
        expect(unbooked.tax).toBe("320000.00");
        expect(step(run({ adjusted: { preTax: "0", tax: "0" }, historic: { preTax: "0" } }, { directors: { amount: "600000.00", people: 2, booked: false } }), "Honorarios")).toBe("-25000.00");
    });
    it("donaciones hasta el 5 % de la ganancia neta", () => {
        const r = run({}, { donations: "200000.00" });
        expect(step(r, "Donaciones")).toBe("140000.00");
        expect(r.result).toBe("1140000.00");
    });
    it("pérdidas: primero la más vieja, actualiza desde 2025 y vence a los cinco años", () => {
        const r = run({}, { losses: { "2020-12": "5.00", "2021-12": "300000.00", "2025-12": "800000.00" } });
        expect(step(r, "Pérdida del cierre 12/2020")).toBeUndefined();
        expect(step(r, "Pérdida del cierre 12/2021")).toBe("-300000.00");
        expect(step(r, "Pérdida del cierre 12/2025")).toBe("-700000.00");
        expect(r.lossesLeft).toEqual({ "2025-12": "240000.00" });
        expect(r.tax).toBe("0.00");
    });
    it("el impuesto a los débitos no genera saldo a favor; las retenciones sí", () => {
        expect(run({}, { credits: { BANK_TAX: "300000.00" } }).balance).toBe("0.00");
        expect(run({}, { credits: { BANK_TAX: "50000.00", WITHHOLDING: "250000.00" } }).balance).toBe("-50000.00");
    });
    it("avisa cuando el impuesto a los débitos quedó como gasto y como pago a cuenta", () => {
        const twice = (BANK_TAX: string, bankTax = { expense: "67000.00", asset: "33000.00" }, over: Partial<CompanyInput> = {}) => run({ bankTax, ...over }, { credits: { BANK_TAX } }).bankTaxTwice;
        expect(twice("100000.00")).toBe("67000.00");
        expect(twice("60000.00")).toBe("27000.00");
        expect(twice("33000.00")).toBe("0.00");
        expect(twice("0.00")).toBe("0.00");
        // El sobrante de otro ejercicio no puede sumar más que el gasto.
        expect(twice("900000.00")).toBe("67000.00");
        expect(twice("100000.00", undefined, { simple: true })).toBe(twice("100000.00"));
    });
    it("reconoce el impuesto a los débitos por el nombre", () => {
        for (const n of ["Impuesto a los débitos y créditos (no computable)", "Imp. Ley 25413", "Imp. Ley 25.412", "Imp. Déb. y Créd.", "Impuesto sobre los Créditos y Débitos", "IDCB"]) expect(isBankTax(n), n).toBe(true);
        for (const n of ["IVA débito y crédito fiscal", "Gastos bancarios", "Tarjetas de débito", "Impuesto a las ganancias"]) expect(isBankTax(n), n).toBe(false);
    });
    describe("sociedad simple", () => {
        const partners = [{ cuit: "20-11111111-2", name: "Uno", percent: "33.3333" }, { cuit: "27-11111111-4", name: "Dos", percent: "66.6667" }];
        it("reparte todo el resultado y suma los retiros a quien los hizo", () => {
            const r = run({ simple: true, partners }, { withdrawals: { "20-11111111-2": "100.00" } });
            expect(r.tax).toBeNull();
            expect(r.balance).toBeNull();
            expect(r.shares!.map((s) => s.total)).toEqual(["333433.00", "666667.00"]);
        });
        it("reparte retenciones, percepciones, impuesto a los débitos y donaciones; las donaciones no bajan su resultado", () => {
            const base = run({ simple: true, partners }).result;
            const r = run({ simple: true, partners }, { donations: "300.00", credits: { WITHHOLDING: "100.00", PERCEPTION: "10.00", BANK_TAX: "1.00", ADVANCE: "999.00" } });
            expect(Number(r.result) - Number(base)).toBe(300);
            const total = (k: "withholding" | "perception" | "bankTax" | "donations") => r.shares!.reduce((n, s) => n + Math.round(Number(s[k]) * 100), 0) / 100;
            expect([total("withholding"), total("perception"), total("bankTax"), total("donations")]).toEqual([100, 10, 1, 300]);
            expect(r.shares![0].withholding).toBe("33.33");
        });
        it("también reparte la pérdida", () => expect(run({ simple: true, partners, historic: { preTax: "-100.00" } }).shares!.map((s) => s.amount)).toEqual(["-33.33", "-66.67"]));
        it("sin el 100 % de las participaciones no reparte", () => expect(run({ simple: true, partners: partners.slice(1) }).shares).toBeNull());
        it("si optó, tributa como sociedad de capital", () => expect(run({ simple: true, partners }, { opted: true }).tax).toBe("250000.00"));
    });
    it("valida lo que llega", () => {
        expect(parseCompanyData(EMPTY_COMPANY).ok).toBe(true);
        for (const bad of [null, {}, { ...EMPTY_COMPANY, donations: "-1" }, { ...EMPTY_COMPANY, losses: { "2025-13": "1.00" } }, { ...EMPTY_COMPANY, credits: { toString: "1.00" } }, { ...EMPTY_COMPANY, adjustments: [{ kind: "OTHER", sign: "ADD", amount: "0.00", note: "" }] }, { ...EMPTY_COMPANY, movements: [{ kind: "PURCHASE", month: "2026-00", amount: "1.00", note: "" }] }]) expect(parseCompanyData(bad).ok).toBe(false);
    });
    describe("rentas del exterior", () => {
        const item = { note: "Dividendos", income: "400000.00", expenses: "0.00", tax: "60000.00", booked: "340000.00", securities: false };
        const foreign = (o: Partial<CompanyData["foreign"]> = {}) => ({ foreign: { items: [item], losses: {}, securitiesLosses: {}, credits: {}, ...o } });
        const books = (preTax: string) => ({ adjusted: { preTax, tax: "0.00" }, historic: { preTax } });
        it("separa lo registrado, suma la ganancia antes del impuesto de allá y descuenta ese impuesto", () => {
            const r = run(books("1340000.00"), foreign());
            expect(step(r, "Se separa")).toBe("-340000.00");
            expect(r.result).toBe("1000000.00");
            expect(step(r, "Resultado del exterior")).toBe("400000.00");
            expect(r.tax).toBe("350000.00");
            expect(step(r, "Impuesto análogo")).toBe("-60000.00");
            expect(r).toMatchObject({ balance: "290000.00", advanceBase: "290000.00" });
        });
        it("el crédito llega hasta lo que aumenta el impuesto y el resto queda para cinco años", () => {
            const r = run(books("1340000.00"), foreign({ items: [{ ...item, tax: "150000.00" }], credits: { "2020-12": "9.00", "2021-12": "30000.00" } }));
            expect(step(r, "Impuesto análogo")).toBe("-100000.00");
            expect(r.notes).toContain("Queda impuesto pagado en el exterior para usar en los próximos ejercicios: 12/2026, $ 80.000,00.");
        });
        it("en el tramo alto, el límite usa el impuesto marginal", () => {
            const r = run(books("300000000.00"), foreign({ items: [{ ...item, income: "1000000.00", tax: "999999.00", booked: "0.00" }] }));
            expect(step(r, "Impuesto análogo")).toBe("-300000.00");
        });
        it("la pérdida del exterior no baja la ganancia argentina", () => {
            const r = run(books("900000.00"), foreign({ items: [{ ...item, income: "0.00", expenses: "100000.00", tax: "0.00", booked: "-100000.00" }] }));
            expect(r).toMatchObject({ result: "1000000.00", tax: "250000.00", balance: "250000.00" });
            expect(r.notes.join()).toContain("El exterior da pérdida de $ 100.000,00");
        });
        it("la pérdida argentina del año y las anteriores bajan la ganancia del exterior, después de las del exterior", () => {
            const r = run(books("-100000.00"), { ...foreign({ items: [{ ...item, booked: "0.00" }], losses: { "2024-12": "50000.00" } }), losses: { "2023-12": "300000.00" } });
            // 400.000 − 50.000 − 100.000 = 250.000, que absorbe parte de los 300.000.
            expect(r).toMatchObject({ tax: "0.00", lossesLeft: { "2023-12": "50000.00" } });
            expect(r.notes.join()).not.toContain("da pérdida impositiva");
            expect(r.notes).toContain("Queda impuesto pagado en el exterior para usar en los próximos ejercicios: 12/2026, $ 60.000,00.");
        });
        it("la pérdida argentina que no entra queda para los próximos", () => {
            expect(run(books("-500000.00"), foreign({ items: [{ ...item, booked: "0.00" }] })).notes.join()).toContain("pérdida impositiva de $ 100.000,00, después de compensar");
        });
        it("la sociedad simple reparte el resultado y el impuesto del exterior, sin mezclarlo con el argentino", () => {
            const r = run({ ...books("1340000.00"), simple: true, partners: [{ cuit: "20-11111111-2", name: "Uno", percent: "33.33" }, { cuit: "27-11111111-4", name: "Dos", percent: "66.67" }] }, foreign());
            expect(r.shares).toMatchObject([{ amount: "333300.00", foreign: "133320.00", foreignTax: "19998.00" }, { amount: "666700.00", foreign: "266680.00", foreignTax: "40002.00" }]);
        });
        describe("acciones y títulos (art. 132)", () => {
            const sale = (income: string, expenses = "0.00") => ({ note: "Venta", income, expenses, tax: "0.00", booked: "0.00", securities: true }), dividends = { ...item, tax: "0.00", booked: "0.00" };
            it("su pérdida no baja otras ganancias, ni argentinas ni del exterior", () => {
                const r = run(books("1000000.00"), foreign({ items: [dividends, sale("100000.00", "900000.00")] }));
                expect(r.tax).toBe(run(books("1000000.00"), foreign({ items: [dividends] })).tax);
                expect(step(r, "Resultado del exterior")).toBe("400000.00");
                expect(r.notes.join()).toContain("acciones y títulos del exterior dan pérdida de $ 800.000,00");
                expect(r.notes.join()).not.toContain("El exterior da pérdida");
            });
            it("las anteriores bajan sólo esas ventas, con IPC, y lo que queda se suma al resto", () => {
                const r = run(books("1000000.00"), foreign({ items: [dividends, sale("500000.00")], securitiesLosses: { "2020-12": "9.00", "2024-12": "100000.00", "2025-12": "80000.00" } }));
                // 500.000 − 100.000 − 80.000 × 200/160 = 300.000; más 400.000 y 1.000.000, al 25 %.
                expect(r.tax).toBe("425000.00");
                const left = run(books("1000000.00"), foreign({ items: [dividends, sale("50000.00")], securitiesLosses: { "2025-12": "80000.00" } }));
                expect(left.tax).toBe("350000.00");
                expect(left.notes).toContain("Acciones y títulos del exterior: quedan pérdidas para el próximo ejercicio, en pesos de su cierre: 12/2025, $ 40.000,00.");
            });
            it("no se cruza con las acciones argentinas; otras pérdidas del exterior sí bajan esa ganancia", () => {
                const local = { specific: { items: [], losses: { SECURITIES: { "2024-12": "500000.00" }, DERIVATIVES: {} } } };
                expect(run(books("0.00"), { ...foreign({ items: [sale("400000.00")] }), ...local }).tax).toBe("100000.00");
                expect(run(books("0.00"), foreign({ items: [sale("400000.00"), { ...dividends, income: "0.00", expenses: "100000.00" }], losses: { "2024-12": "100000.00" } })).tax).toBe("50000.00");
            });
            it("en la sociedad simple la ganancia pasa aparte y la pérdida no pasa", () => {
                const simple = { ...books("0.00"), simple: true, partners: [{ cuit: "20-11111111-2", name: "Uno", percent: "40" }, { cuit: "27-11111111-4", name: "Dos", percent: "60" }] };
                expect(run(simple, foreign({ items: [dividends, sale("300000.00")], securitiesLosses: { "2024-12": "100000.00" } })).shares).toMatchObject([{ foreign: "160000.00", foreignSales: "80000.00" }, { foreign: "240000.00", foreignSales: "120000.00" }]);
                const lost = run(simple, foreign({ items: [dividends, sale("0.00", "300000.00")] }));
                expect(lost.shares).toMatchObject([{ foreign: "160000.00", foreignSales: "0.00" }, { foreign: "240000.00", foreignSales: "0.00" }]);
                expect(lost.notes.join()).toContain("ni pasa a los socios");
            });
        });
        it("valida y acepta papeles viejos", () => {
            const { securities, ...oldItem } = item;
            expect(parseCompanyData({ ...EMPTY_COMPANY, foreign: { items: [oldItem], losses: {}, credits: {} } })).toEqual({ ok: true, value: { ...EMPTY_COMPANY, ...foreign({ items: [{ ...item, securities }] }) } });
            expect(parseCompanyData({ ...EMPTY_COMPANY, ...foreign({ securitiesLosses: { "2024-12": "0.00" } }) }).ok).toBe(false);
            expect(parseCompanyData({ ...EMPTY_COMPANY, foreign: undefined })).toEqual({ ok: true, value: EMPTY_COMPANY });
            expect(parseCompanyData({ ...EMPTY_COMPANY, ...foreign({ items: [{ ...item, booked: "-1.00" }] }) }).ok).toBe(true);
            for (const f of [{ items: [{ ...item, income: "-1" }] }, { items: [{ ...item, booked: "--1" }] }, { losses: { x: "1.00" } }, { credits: { "2025-12": "0.00" } }]) expect(parseCompanyData({ ...EMPTY_COMPANY, ...foreign(f) }).ok).toBe(false);
        });
    });
    describe("autos y representación", () => {
        const car = { assetId: "", name: "Auto", depreciation: "6000000.00", years: 5, expenses: "1000000.00" };
        it("de cada auto deduce la cuota de uno de $ 20.000 y $ 7.200 de gastos", () => {
            const r = run({}, { cars: [car] });
            expect(step(r, "Autos: amortización")).toBe("5996000.00");
            expect(step(r, "Autos: gastos")).toBe("992800.00");
            expect(r.result).toBe("7988800.00");
        });
        it("lo que le sobra a un auto no cubre a otro, y por debajo del tope no ajusta", () => {
            const small = { ...car, depreciation: "1000.00", expenses: "200.00" };
            expect(run({}, { cars: [small] }).result).toBe("1000000.00");
            expect(run({}, { cars: [small, { ...car, depreciation: "4001.00", expenses: "7201.00" }] }).result).toBe("1000002.00");
        });
        it("representación: hasta el 1,5 % de los sueldos", () => {
            expect(step(run({}, { representation: { amount: "20000.00", wages: "1000000.00" } }), "Gastos de representación")).toBe("5000.00");
            expect(run({}, { representation: { amount: "15000.00", wages: "1000000.00" } }).result).toBe("1000000.00");
            expect(run({}, { representation: { amount: "20000.00", wages: "0.00" } }).result).toBe("1020000.00");
        });
        it("también en la sociedad simple", () => expect(run({ simple: true, partners: [] }, { cars: [car] }).result).toBe("7988800.00"));
        it("propone por el nombre", () => {
            for (const n of ["Rodados", "Auto Sintético", "Automóvil", "Vehículos"]) expect(looksLikeCar(n), n).toBe(true);
            for (const n of ["Autoelevador", "Muebles y útiles", "Sistema automático"]) expect(looksLikeCar(n), n).toBe(false);
        });
        it("acepta papeles viejos y rechaza datos inválidos", () => {
            expect(parseCompanyData({ ...EMPTY_COMPANY, cars: undefined, representation: undefined })).toEqual({ ok: true, value: EMPTY_COMPANY });
            for (const bad of [{ cars: [{ ...car, years: 0 }] }, { cars: [{ ...car, expenses: "-1" }] }, { cars: {} }, { representation: { amount: "1.00" } }]) expect(parseCompanyData({ ...EMPTY_COMPANY, ...bad }).ok).toBe(false);
        });
    });
    describe("anticipos", () => {
        const prior = { name: "2025", closed: true, base: "1000000.00", favor: "100000.00" };
        const plan = (o: Partial<Parameters<typeof planAdvances>[0]> = {}, d: Partial<CompanyData> = {}) => planAdvances({ startDate: "2026-01-01", endDate: "2026-12-31", cuit: "30-11111111-4", prior, bankTax: { expense: "0.00", asset: "50000.00" }, nextBase: null, ...o }, { ...EMPTY_COMPANY, ...d });
        it("son nueve del 11,11 %, desde el sexto mes después del cierre anterior", () => {
            const rows = plan().rows!;
            expect(rows.map((r) => r.amount)).toEqual(Array(9).fill("111100.00"));
            // 13/06 es sábado y 15/06 feriado: el primer grupo pasa al 16 y el segundo, al 17.
            expect(rows[0]).toMatchObject({ number: 1, dueDate: "2026-06-17", estimated: false });
            expect(rows[8]).toMatchObject({ number: 9, estimated: true });
            expect(rows[8].dueDate!.slice(0, 7)).toBe("2027-02");
        });
        it("la base cargada reemplaza a la propuesta; sin ninguna, no hay importe", () => {
            expect(plan({}, { advances: { base: "500000.00", paid: {} } }).rows![0].amount).toBe("55550.00");
            expect(plan({}, { advances: { base: "0.00", paid: {} } }).rows![0].amount).toBe("0.00");
            expect(plan({ prior: null }).rows![0].amount).toBeNull();
        });
        it("por debajo de $ 2.500 no se ingresan", () => {
            expect(plan({ prior: { ...prior, base: "22502.25" } }).rows![0].amount).toBe("2500.00");
            expect(plan({ prior: { ...prior, base: "22500.00" } }).rows![0].amount).toBe("0.00");
        });
        it("no calcula el régimen anterior ni ejercicios irregulares", () => {
            expect(plan({ startDate: "2024-12-01", endDate: "2025-11-30" }).rows).toBeNull();
            expect(plan({ startDate: "2025-01-01", endDate: "2025-12-31" }).rows).toHaveLength(9);
            expect(plan({ startDate: "2026-04-01" }).rows).toBeNull();
        });
        it("avisa si el saldo a favor o el impuesto a los débitos se usan dos veces", () => {
            const paid = { 1: { PRIOR_BALANCE: "100000.00", BANK_TAX: "11100.00" } };
            expect(plan({}, { advances: { base: "", paid } }).notes).toEqual([]);
            expect(plan({}, { advances: { base: "", paid }, credits: { PRIOR_BALANCE: "100000.00", BANK_TAX: "50000.00" } }).notes).toEqual([expect.stringContaining("sobran $ 100.000,00"), expect.stringContaining("se usaron $ 61.100,00")]);
            expect(plan({ prior: null }, { advances: { base: "", paid }, credits: { PRIOR_BALANCE: "1.00" } }).notes).toEqual([expect.stringContaining("también en la declaración")]);
        });
        it("lo cancelado pasa a la declaración y reemplaza el total cargado a mano", () => {
            const r = run({}, { advances: { base: "", paid: { 1: { PAID: "10000.00", BANK_TAX: "5000.00" }, 2: { PRIOR_BALANCE: "1000.00" } } }, credits: { ADVANCE: "99999.00", WITHHOLDING: "30000.00", BANK_TAX: "7000.00" } });
            expect(step(r, "Anticipos pagados")).toBe("-16000.00");
            expect(r.balance).toBe("197000.00");
        });
        it("la base del ejercicio siguiente resta retenciones y percepciones, no el resto", () => {
            const r = run({}, { credits: { WITHHOLDING: "30000.00", PERCEPTION: "20000.00", BANK_TAX: "7000.00", PRIOR_BALANCE: "5000.00", ADVANCE: "1.00" } });
            expect(r.advanceBase).toBe("200000.00");
            expect(plan({ nextBase: r.advanceBase }).next).toEqual({ amount: "22220.00", count: 9, from: "2027-06" });
        });
        it("el impuesto a los débitos usado en anticipos tampoco se deduce", () => {
            expect(run({ bankTax: { expense: "8000.00", asset: "0.00" } }, { advances: { base: "", paid: { 1: { BANK_TAX: "5000.00" } } } }).bankTaxTwice).toBe("5000.00");
        });
        it("acepta papeles viejos y rechaza datos inválidos", () => {
            expect(parseCompanyData({ ...EMPTY_COMPANY, advances: undefined })).toMatchObject({ ok: true, value: { advances: { base: "", paid: {} } } });
            for (const advances of [null, {}, { base: "x", paid: {} }, { base: "", paid: { 10: {} } }, { base: "", paid: { 1: { OTRO: "1.00" } } }, { base: "", paid: { 1: { PAID: "-1" } } }]) expect(parseCompanyData({ ...EMPTY_COMPANY, advances }).ok).toBe(false);
        });
    });
    describe("quebrantos específicos (art. 25)", () => {
        const item = { kind: "SECURITIES" as const, note: "Bonos", result: "-100000.00", booked: "-100000.00" };
        const specific = (over: { items?: CompanyData["specific"]["items"]; SECURITIES?: Record<string, string>; DERIVATIVES?: Record<string, string> }) => ({ specific: { items: over.items ?? [], losses: { SECURITIES: over.SECURITIES ?? {}, DERIVATIVES: over.DERIVATIVES ?? {} } } });
        const books = (preTax: string) => ({ adjusted: { preTax, tax: "0.00" }, historic: { preTax } });
        it("la pérdida en acciones no baja la ganancia del negocio", () => {
            const r = run(books("900000.00"), specific({ items: [item] }));
            expect(r).toMatchObject({ result: "1000000.00", tax: "250000.00" });
            expect(r.notes.join()).toContain("pérdida de $ 100.000,00. No baja otras ganancias");
        });
        it("dentro de la clase se compensan; entre clases, no", () => {
            const gain = { ...item, note: "Acciones", result: "60000.00", booked: "50000.00" };
            // Clase: −100.000 + 60.000 = −40.000. Balance: 1.000.000 + 10.000 de diferencia + 40.000.
            expect(run({}, specific({ items: [item, gain] })).result).toBe("1050000.00");
            expect(run({}, specific({ items: [item, { ...gain, kind: "DERIVATIVES" }] })).result).toBe("1110000.00");
        });
        it("las anteriores se usan sólo contra su clase, actualizadas, y vencen a los cinco años", () => {
            const r = run({}, specific({ items: [{ ...item, result: "300000.00", booked: "300000.00" }], SECURITIES: { "2020-12": "9.00", "2023-12": "50000.00", "2025-12": "400000.00" }, DERIVATIVES: { "2024-12": "70000.00" } }));
            // 300.000 − 50.000 = 250.000, de los 400.000 × 200/160 = 500.000.
            expect(r).toMatchObject({ result: "1000000.00", tax: "175000.00", specificLeft: { SECURITIES: { "2025-12": "200000.00" }, DERIVATIVES: { "2024-12": "70000.00" } } });
        });
        it("si el resto da pérdida, primero compensa dentro de la clase y la pérdida general queda entera", () => {
            const r = run(books("-100000.00"), specific({ items: [{ ...item, result: "80000.00", booked: "80000.00" }], SECURITIES: { "2024-12": "80000.00" } }));
            expect(r.tax).toBe("0.00");
            expect(r.specificLeft.SECURITIES).toEqual({});
            expect(r.notes.join()).toContain("pérdida impositiva de $ 180.000,00");
        });
        it("la sociedad simple no pasa la pérdida a los socios y reparte después de usar las anteriores", () => {
            const partners = [{ cuit: "20-11111111-2", name: "Uno", percent: "50" }, { cuit: "27-11111111-4", name: "Dos", percent: "50" }];
            const loss = run({ ...books("900000.00"), simple: true, partners }, specific({ items: [item] }));
            expect(loss.shares).toMatchObject([{ amount: "500000.00" }, { amount: "500000.00" }]);
            expect(loss.notes.join()).toContain("ni pasa a los socios");
            const r = run({ simple: true, partners }, specific({ items: [{ ...item, result: "300000.00", booked: "300000.00" }], SECURITIES: { "2024-12": "100000.00" } }));
            expect(r.shares).toMatchObject([{ amount: "450000.00" }, { amount: "450000.00" }]);
            expect(step(r, "Resultado para repartir")).toBe("900000.00");
        });
        it("valida y acepta papeles viejos", () => {
            expect(parseCompanyData({ ...EMPTY_COMPANY, specific: undefined })).toEqual({ ok: true, value: EMPTY_COMPANY });
            const good = { ...EMPTY_COMPANY, ...specific({ items: [item], DERIVATIVES: { "2025-12": "1.00" } }) };
            expect(parseCompanyData(good)).toEqual({ ok: true, value: good });
            for (const s of [{}, { items: [], losses: { SECURITIES: {} } }, specific({ items: [{ ...item, result: "--1" }] }).specific, specific({ items: [{ ...item, kind: "OTRA" as never }] }).specific, specific({ SECURITIES: { x: "1.00" } }).specific]) expect(parseCompanyData({ ...EMPTY_COMPANY, specific: s }).ok).toBe(false);
        });
    });
    it("suma meses", () => { expect(addMonths("2026-01", -1)).toBe("2025-12"); expect(addMonths("2026-12", -36)).toBe("2023-12"); });
});

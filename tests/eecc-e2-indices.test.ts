import { describe, it, expect, afterEach } from "vitest";
import { findIndexFileUrl, nextMonth, parseIndexWorkbook, planIndexImport, FacpceIndexError } from "@/lib/eecc/facpce-index";
import { facpceCronAuthorized } from "@/lib/eecc/facpce-cron-auth";
import { SERIES, syntheticWorkbook } from "./helpers/facpce-index-synth";


describe("índices FACPCE · lectura de la planilla", () => {
    it("lee meses, valor exacto, mes pendiente y fecha anunciada", () => {
        const p = parseIndexWorkbook(syntheticWorkbook(SERIES));
        expect(p.values).toHaveLength(13);
        expect(p.values[0]).toEqual({ month: "2030-01", value: "100.123456789012" });
        expect(p.values[12]).toEqual({ month: "2031-01", value: "127.5" });
        expect(p.pendingMonth).toBe("2031-02");
        expect(p.nextPublication).toBe("2031-03-16");
    });
    it("rechaza un formato distinto, saltos de mes, valores inválidos y series cortas", () => {
        expect(() => parseIndexWorkbook(syntheticWorkbook(SERIES, { header: ["MES", "IPC"] }))).toThrow(/encabezado/);
        expect(() => parseIndexWorkbook(syntheticWorkbook(SERIES.filter((r) => !(r[0] === 2030 && r[1] === 6))))).toThrow(/salta/);
        expect(() => parseIndexWorkbook(syntheticWorkbook(SERIES.map((r) => (r[1] === 3 ? [r[0], r[1], -1] : r)) as typeof SERIES))).toThrow(/inválido/);
        expect(() => parseIndexWorkbook(syntheticWorkbook(SERIES.slice(8)))).toThrow(/menos de 12/);
        expect(() => parseIndexWorkbook(Buffer.from("no es un excel"))).toThrow(FacpceIndexError);
    });
    it("sin mes pendiente ni nota: lee igual", () => {
        const p = parseIndexWorkbook(syntheticWorkbook(SERIES.slice(0, 13), { note: "otra cosa" }));
        expect([p.values.length, p.pendingMonth, p.nextPublication]).toEqual([13, null, null]);
    });
    it("nextMonth pasa de diciembre a enero", () => {
        expect(nextMonth("2030-12")).toBe("2031-01");
        expect(nextMonth("2030-09")).toBe("2030-10");
    });
});

describe("índices FACPCE · enlace en la página", () => {
    const base = "https://www.facpce.org.ar/wp-content/uploads";
    it("toma la planilla oficial más reciente del sitio de FACPCE", () => {
        const html = `<a href="${base}/2020/05/MetodologiaIndices.pdf">Metodología</a>
            <a href='${base}/2031/01/Indice-FACPCE-Res.-JG-539-18-2030-12.xlsx'>Indice</a>
            <a href="${base}/2031/02/Indice-FACPCE-Res.-JG-539-18-2031-01.xlsx">Indice</a>`;
        expect(findIndexFileUrl(html)).toBe(`${base}/2031/02/Indice-FACPCE-Res.-JG-539-18-2031-01.xlsx`);
    });
    it("ignora otros sitios, http, parámetros y otros archivos", () => {
        const html = `<a href="https://otro.example/wp-content/uploads/2031/02/Indice-FACPCE-Res.-JG-539-18-2031-01.xlsx">x</a>
            <a href="http://www.facpce.org.ar/wp-content/uploads/2031/02/Indice-FACPCE-Res.-JG-539-18-2031-01.xlsx">x</a>
            <a href="${base}/2031/02/Indice-FACPCE-Res.-JG-539-18-2031-01.xlsx?x=1">x</a>
            <a href="${base}/2031/02/Indice-y-actualizacion-ingresos-RT54-2031-01.pdf">x</a>`;
        expect(() => findIndexFileUrl(html)).toThrow(/no se encontró/);
    });
});

describe("índices FACPCE · qué se carga", () => {
    const parsed = parseIndexWorkbook(syntheticWorkbook(SERIES));
    it("base vacía: carga toda la serie publicada", () => {
        const plan = planIndexImport([], parsed);
        expect([plan.added.length, plan.discrepancies, plan.missing]).toEqual([13, [], []]);
    });
    it("agrega sólo los meses nuevos y avisa (sin aplicar) los valores revisados", () => {
        const stored = parsed.values.slice(0, 11).map((v) => (v.month === "2030-05" ? { ...v, value: "108.7" } : v));
        const plan = planIndexImport(stored, parsed);
        expect(plan.added.map((a) => a.month)).toEqual(["2030-12", "2031-01"]);
        expect(plan.discrepancies).toEqual([{ month: "2030-05", stored: "108.7", published: "108.75" }]);
        expect(planIndexImport(parsed.values.map((v) => ({ ...v, value: String(Number(v.value)) })), parsed)).toEqual({ added: [], discrepancies: [], missing: [] });
    });
    it("informa meses cargados que la planilla ya no trae y rechaza huecos", () => {
        const plan = planIndexImport([{ month: "2029-12", value: "99" }, ...parsed.values.slice(0, 2)], parsed);
        expect(plan.missing).toEqual(["2029-12"]);
        expect(() => planIndexImport([{ month: "2029-10", value: "99" }], parsed)).toThrow(/mes siguiente/);
    });
});

describe("índices FACPCE · token de la tarea programada", () => {
    const prev = process.env.FACPCE_INDEX_CRON_TOKEN;
    afterEach(() => { process.env.FACPCE_INDEX_CRON_TOKEN = prev; });
    it("exige el token exacto de 32 caracteres o más", () => {
        process.env.FACPCE_INDEX_CRON_TOKEN = "x".repeat(40);
        expect(facpceCronAuthorized(`Bearer ${"x".repeat(40)}`)).toBe(true);
        expect(facpceCronAuthorized(`Bearer ${"x".repeat(39)}y`)).toBe(false);
        expect(facpceCronAuthorized(null)).toBe(false);
        process.env.FACPCE_INDEX_CRON_TOKEN = "corto";
        expect(facpceCronAuthorized("Bearer corto")).toBe(false);
        delete process.env.FACPCE_INDEX_CRON_TOKEN;
        expect(facpceCronAuthorized("Bearer ")).toBe(false);
    });
});

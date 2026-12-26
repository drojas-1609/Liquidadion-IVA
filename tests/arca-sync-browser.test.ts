import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { downloadArca, ArcaBrowserError, type ArcaDownloadTask } from "@/lib/arca-sync/browser";
import { sealCredential } from "@/lib/arca-sync/credential-crypto";
import { PORTAL_HEADERS, PORTAL_TURIVA_HEADERS, parsePortalDownload } from "@/lib/libro-iva-import/portal-csv";
import { fakeArca, syntheticTaxText, type FakeArcaOptions } from "./_fixtures/fake-arca";

/**
 * Recorrido del conector contra un ARCA simulado (tests/_fixtures/fake-arca.ts).
 * Necesita un Chromium ejecutable: ARCA_TEST_CHROMIUM o, en Linux, el de
 * @sparticuz/chromium (el mismo que usa la función). Si no hay, se omite.
 */
const ADMIN = "20111111112";
const COMPANY = "30222222223";
const KEY = "ab".repeat(32);
const scope = { clientId: "client", organizationId: "org", targetCuit: COMPANY };

let executablePath: string | undefined;
beforeAll(async () => {
    if (process.env.ARCA_TEST_CHROMIUM) executablePath = process.env.ARCA_TEST_CHROMIUM;
    else if (process.platform === "linux") {
        const chromium = (await import("@sparticuz/chromium")).default;
        executablePath = await chromium.executablePath();
    }
    if (executablePath && !existsSync(executablePath)) executablePath = undefined;
    vi.stubEnv("ARCA_CLIENT_CREDENTIAL_KEY", KEY);
}, 60_000);
afterAll(() => vi.unstubAllEnvs());

const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
afterEach(() => warn.mockClear());
const steps = () => warn.mock.calls.map((call) => String(call[0]));

function task(source: ArcaDownloadTask["source"], extra: Partial<ArcaDownloadTask> = {}): ArcaDownloadTask {
    const envelope = sealCredential({ cuit: ADMIN, password: "clave-de-prueba" }, scope, Buffer.from(KEY, "hex"));
    return { cuit: COMPANY, clientId: "client", organizationId: "org", storedCredential: { targetCuit: COMPANY, envelope }, year: 2026, month: 10, source, condition: "Monotributo", ...extra };
}

function arca(extra: Partial<FakeArcaOptions> = {}) {
    return fakeArca({ loginCuit: ADMIN, loginName: "ADMINISTRADOR DE PRUEBA", represented: [{ cuit: COMPANY, name: "SOCIEDAD DE PRUEBA S. A. S." }], ...extra });
}

async function run(source: ArcaDownloadTask["source"], fake: ReturnType<typeof fakeArca>, extra: Partial<ArcaDownloadTask> = {}) {
    return downloadArca(task(source, extra), { executablePath, prepareContext: fake.install });
}

const failure = async (promise: Promise<unknown>) => promise.then(() => "sin error", (error) => error instanceof ArcaBrowserError ? error.code : `otro: ${String(error)}`);
const perception = { agent: "30333333334", tax: "767", regime: "493", date: "15/10/2026", certificate: "497700", operation: "PERCEPCION", amount: "103,10", number: "507343663" };
const retention = { ...perception, tax: "216", regime: "831", operation: "RETENCION", certificate: "000012345678", amount: "1.250,00" };

describe.skipIf(process.platform !== "linux" && !process.env.ARCA_TEST_CHROMIUM)("conector de ARCA contra pantallas simuladas", { timeout: 90_000 }, () => {
    it("percepciones propias: utiliza la versión anterior cuando el portal la ofrece", async () => {
        const file = syntheticTaxText([perception]);
        const fake = arca({ loginCuit: COMPANY, represented: [], taxExports: { "767:Percepcion": file } });
        const envelope = sealCredential({ cuit: COMPANY, password: "sintetica" }, scope, Buffer.from(KEY, "hex"));
        const result = await run("PERCEPTIONS", fake, { storedCredential: { targetCuit: COMPANY, envelope } });
        expect(fake.log.taxQueries).toEqual([expect.objectContaining({ impuesto: "767", retencionPercepcion: "Percepcion" })]);
        expect(Buffer.from(result.files[0].file, "base64")).toEqual(Buffer.from(file));
    });
    it.each(["menu", "direct"] as const)("percepciones propias: exportación %s", async (mode) => {
        const text = syntheticTaxText([perception]);
        const fake = arca({ loginCuit: COMPANY, represented: [], modernTaxExport: mode, taxExports: { "767:Percepcion": text } });
        const envelope = sealCredential({ cuit: COMPANY, password: "sintetica" }, scope, Buffer.from(KEY, "hex"));
        const result = await run("PERCEPTIONS", fake, { storedCredential: { targetCuit: COMPANY, envelope } });
        expect(result.files).toHaveLength(1);
        expect(Buffer.from(result.files[0].file, "base64")).toEqual(Buffer.from(text));
    });
    it("retenciones propias: en el mes en curso consulta hasta hoy", async () => {
        const envelope = sealCredential({ cuit: COMPANY, password: "sintetica" }, scope, Buffer.from(KEY, "hex"));
        const own = { storedCredential: { targetCuit: COMPANY, envelope } };
        const screen = () => arca({ loginCuit: COMPANY, represented: [], modernTaxExport: "direct", modernTaxLastDay: "20261009" });
        // 23:30 del 9 en Argentina: en UTC ya es 10.
        vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-10T02:30:00Z") });
        try {
            expect(await run("RETENTIONS", screen(), own)).toEqual({ files: [], empty: true });
            // Un mes terminado sigue pidiéndose completo: esta pantalla no lo acepta y el registro dice dónde se cortó.
            vi.setSystemTime(new Date("2026-11-02T12:00:00Z"));
            expect(await failure(run("RETENTIONS", screen(), own))).toBe("ARCA_TIMEOUT_QUERY");
            expect(steps()).toContain("[arca-sync] timeout step=tax-modern-wait-results");
        } finally { vi.useRealTimers(); }
    });
    describe("Mis Retenciones, versión anterior, de una sociedad representada", () => {
        it("percepciones: completa el formulario y toma el texto que se abre en la pestaña", async () => {
            const text = syntheticTaxText([perception]);
            const fake = arca({ taxExports: { "767:Percepcion": text } });
            const result = await run("PERCEPTIONS", fake);
            expect(result.empty).toBe(false);
            expect(result.files).toHaveLength(1);
            expect(Buffer.from(result.files[0].file, "base64").equals(Buffer.from(text))).toBe(true);
            expect(fake.log.taxQueries).toEqual([expect.objectContaining({
                cuitRetenido: COMPANY, impuesto: "767", retencionPercepcion: "Percepcion", fechaRetencionDesde: "01102026", fechaRetencionHasta: "31102026",
            })]);
        });

        it("retenciones: acepta que el impuesto 216 deje visible un solo tipo y consulta también el 767", async () => {
            const text = syntheticTaxText([retention]);
            const fake = arca({ taxExports: { "216:Retencion": text } });
            const result = await run("RETENTIONS", fake);
            expect(result.files).toHaveLength(1);
            expect(Buffer.from(result.files[0].file, "base64").equals(Buffer.from(text))).toBe(true);
            expect(fake.log.taxQueries.map((q) => `${q.impuesto}:${q.retencionPercepcion}`)).toEqual(["216:Retencion", "767:Retencion"]);
        });

        it("sin datos en ningún impuesto: informa vacío, no un error de representación", async () => {
            const result = await run("RETENTIONS", arca());
            expect(result).toEqual({ files: [], empty: true });
        });

        it("también acepta la exportación cuando llega como descarga", async () => {
            const text = syntheticTaxText([perception]);
            const result = await run("PERCEPTIONS", arca({ taxExports: { "767:Percepcion": text }, taxExportMode: "download" }));
            expect(Buffer.from(result.files[0].file, "base64").equals(Buffer.from(text))).toBe(true);
        });

        it("no acepta un resultado de otro contribuyente", async () => {
            const fake = arca({ taxExports: { "767:Percepcion": syntheticTaxText([perception]) }, activeOverride: ADMIN });
            expect(await failure(run("PERCEPTIONS", fake))).toBe("REPRESENTATION_REQUIRED");
            expect(steps()).toContain("[arca-sync] fail step=tax-result-taxpayer code=REPRESENTATION_REQUIRED");
            expect(fake.log.taxExports).toEqual([]);
        });

        it("sesión vencida: lo informa como sesión, no como formato", async () => {
            expect(await failure(run("PERCEPTIONS", arca({ legacySessionExpired: true })))).toBe("ARCA_SESSION");
        });
    });

    describe("Portal IVA (IVA Simple) de una sociedad representada responsable inscripta", () => {
        const csv = new TextEncoder().encode('"Fecha";"Tipo"\n"14/10/2026";"81"\n');
        const RI = { condition: "Responsable Inscripto" } as const;
        const none = { nonTaxedOrExempt: false, creditComputation: null, definitiveImports: false, serviceImports: false, turiva: false, usedGoods: false };

        it.each(["SALES", "PURCHASES"] as const)("si se demora el libro jamás consulta Mis Comprobantes para %s", async (source) => {
            const fake = arca({ portal: { stuck: true } });
            const retries: number[] = [];
            expect(await failure(downloadArca(task(source, { ...RI, initialData: none }), {
                executablePath, prepareContext: fake.install,
                onProgress: async (stage, retry) => { if (stage === "LEDGER") retries.push(retry); },
            }))).toBe("ARCA_TIMEOUT_LEDGER");
            expect(retries).toEqual([0, 1, 2, 3]);
            expect(fake.log.voucherQueries).toEqual([]);
            expect(fake.log.discardedDrafts).toEqual([]);
            expect(fake.log.portalImports).toEqual([]);
        });

        it("completa los datos iniciales, importa desde ARCA y exporta el CSV", async () => {
            const fake = arca({ portal: { found: { compras: 109 }, books: { compras: csv } } });
            const result = await run("PURCHASES", fake, { ...RI, initialData: none });
            expect(result).toEqual({ files: [{ file: Buffer.from(csv).toString("base64"), format: "PORTAL_CSV" }], empty: false });
            expect(fake.log.discardedDrafts).toEqual([]);
            expect(fake.log.initialData).toEqual([{ con: true, ops: [false, false, false, false, false], none: true, forma: null }]);
            expect(fake.log.portalImports).toEqual([{ book: "compras", keep: "Conservar el comprobante previamente incluído", from: "01/10/2026", to: "31/10/2026" }]);
            expect(fake.log.portalExports).toEqual(["compras"]);
            expect(fake.log.voucherQueries).toEqual([]);
        });

        it("trae las dos pestañas a una vista previa con números de línea distintos", async () => {
            function file(headers: readonly string[], code: string) {
                const fields: Record<string, string> = { "Fecha de Emisión": "2026-10-01", "Tipo de Comprobante": code,
                    "Punto de Venta": "1", "Número de Comprobante": "1", "Número de Comprobante Hasta": "1",
                    "Tipo Doc. Comprador": "94", "Tipo de Cambio": "1", "Importe Total": "100" };
                return Buffer.from([headers.join(";"), headers.map(h => fields[h] ?? "").join(";")].join("\r\n"), "latin1");
            }
            const fake = arca({ portal: { found: { ventas: 1, turiva: 1 }, books: {
                ventas: file(PORTAL_HEADERS.SALES, "6"), turiva: file(PORTAL_TURIVA_HEADERS.SALES!, "195"),
            } } });
            const result = await run("SALES", fake, { ...RI, initialData: { ...none, turiva: true } });
            expect(fake.log.portalExports).toEqual(["ventas", "turiva"]);
            expect(result.files).toHaveLength(1);
            const parsed = parsePortalDownload(Buffer.from(result.files[0].file, "base64"), "SALES");
            expect(parsed.fileErrors).toEqual([]);
            expect(parsed.vouchers.records.map(r => [r.line, r.values.portalTuriva])).toEqual([[2, undefined], [4, "1"]]);
        });

        it("consulta compras TurIVA aunque el libro general esté vacío", async () => {
            const header = PORTAL_TURIVA_HEADERS.PURCHASES;
            const data = Buffer.from(header.join(";") + "\r\n", "latin1");
            const fake = arca({ portal: { found: { compras: 0, turiva: 1 }, books: { turiva: data } } });
            const result = await run("PURCHASES", fake, { ...RI, initialData: { ...none, turiva: true } });
            expect(fake.log.portalImports.map(i => i.book)).toEqual(["compras", "turiva"]);
            expect(fake.log.portalExports).toEqual(["turiva"]);
            expect(result.files).toHaveLength(1);
        });
        it("consulta y verifica ambas pestañas de compras antes de informar vacío", async () => {
            const fake = arca({ portal: { found: { compras: 0, turiva: 0 } } });
            const result = await run("PURCHASES", fake, { ...RI, initialData: { ...none, turiva: true } });
            expect(fake.log.portalImports.map(i => i.book)).toEqual(["compras", "turiva"]);
            expect(result).toEqual({ files: [], empty: true });
        });

        it("si la pestaña TurIVA de compras no importa desde ARCA y está vacía, entrega el libro general", async () => {
            const fake = arca({ portal: { noTurivaImport: true, found: { compras: 1 }, books: { compras: csv } } });
            const result = await run("PURCHASES", fake, { ...RI, initialData: { ...none, turiva: true } });
            expect(fake.log.portalExports).toEqual(["compras"]);
            expect(result).toEqual({ files: [{ file: Buffer.from(csv).toString("base64"), format: "PORTAL_CSV" }], empty: false });
        });

        const turivaRun = (source: "SALES" | "PURCHASES", noTurivaTab: true | string) => run(source,
            arca({ portal: { draftExists: true, noTurivaTab, found: { ventas: 1, compras: 1 }, books: { ventas: csv, compras: csv } } }),
            { ...RI, initialData: { ...none, turiva: true } });
        it.each([["SALES", true], ["PURCHASES", "Operaciones TurIVA"]] as const)("si no reconoce la pestaña TurIVA no entrega un libro incompleto: %s", async (source, tab) => {
            expect(await failure(turivaRun(source, tab))).toBe("ARCA_TURIVA_TAB");
            expect(steps()).toContain("[arca-sync] fail step=ledger-turiva-missing code=ARCA_TURIVA_TAB");
        });
        it("compras sin ninguna pestaña TurIVA entrega el libro general", async () => {
            expect(await turivaRun("PURCHASES", true)).toEqual({ files: [{ file: Buffer.from(csv).toString("base64"), format: "PORTAL_CSV" }], empty: false });
        });

        it("marca las operaciones elegidas y la forma de cómputo del crédito", async () => {
            const fake = arca({ portal: { found: { ventas: 3 }, books: { ventas: csv } } });
            await run("SALES", fake, { ...RI, initialData: { ...none, nonTaxedOrExempt: true, creditComputation: "GLOBAL", turiva: true } });
            expect(fake.log.initialData).toEqual([{ con: true, ops: [true, false, false, true, false], none: false, forma: "Con prorrateo global" }]);
            expect(fake.log.portalExports).toEqual(["ventas"]);
        });

        it("con el borrador del período ya abierto no vuelve a pedir datos iniciales", async () => {
            const fake = arca({ portal: { draftExists: true, found: { compras: 2 }, books: { compras: csv } } });
            await run("PURCHASES", fake, { ...RI, initialData: null });
            expect(fake.log.initialData).toEqual([]);
            expect(fake.log.portalExports).toEqual(["compras"]);
        });

        it("abre el libro con accesos por ícono y una sola solicitud de importación", async () => {
            const fake = arca({ portal: { iconsOnly:true, draftExists:true, found:{ ventas:1 }, books:{ ventas:csv } } });
            await run("SALES",fake,RI);
            expect(fake.log.portalImports).toHaveLength(1);
            expect(fake.log.portalExports).toEqual(["ventas"]);
        });

        it("sin comprobantes en ARCA informa vacío sin exportar", async () => {
            const fake = arca({ portal: { draftExists: true, found: { compras: 0 } } });
            expect(await run("PURCHASES", fake, RI)).toEqual({ files: [], empty: true });
            expect(fake.log.portalExports).toEqual([]);
        });

        it.each(["09/2026","11/2026"])("descarta sólo el borrador de otro período %s", async (otherDraft) => {
            const fake = arca({ portal: { otherDraft, found: { compras: 2 }, books: { compras: csv } } });
            await run("PURCHASES", fake, { ...RI, initialData: none });
            expect(fake.log.discardedDrafts).toEqual([otherDraft]);
            expect(fake.log.portalImports).toHaveLength(1);
            expect(fake.log.portalImports[0].from).toBe("01/10/2026");
        });

        it("no descarta el borrador que cargó la app para otro período", async () => {
            const loaded = arca({ portal: { otherDraft: "09/2026" } });
            expect(await failure(run("PURCHASES", loaded, { ...RI, initialData: none, keepDrafts: ["09/2026"] }))).toBe("ARCA_DRAFT_OTHER_PERIOD");
            expect(loaded.log.discardedDrafts).toEqual([]);
            const other = arca({ portal: { otherDraft: "11/2026", found: { compras: 2 }, books: { compras: csv } } });
            await run("PURCHASES", other, { ...RI, initialData: none, keepDrafts: ["09/2026"] });
            expect(other.log.discardedDrafts).toEqual(["11/2026"]);
        });

        it("noviembre con diciembre abierto en formato AAAA-MM", async () => {
            const fake = arca({ portal: { otherDraft: "12/2026", draftNotice: "Existe un borrador pendiente de presentación para el período fiscal 2026-12.", found: { ventas: 1 }, books: { ventas: csv } } });
            await run("SALES", fake, { ...RI, month: 11, initialData: none });
            expect(fake.log.discardedDrafts).toEqual(["12/2026"]);
            expect(fake.log.portalImports.map(x => x.from)).toEqual(["01/11/2026"]);
            expect(fake.log.voucherQueries).toEqual([]);
        });

        it("reanuda un borrador explícito del mes solicitado sin completar datos", async () => {
            const fake = arca({ portal: { otherDraft: "10/2026", resume: true, draftNotice: "Borrador sin presentar del período 10/2026", found: { ventas: 1 }, books: { ventas: csv } } });
            await run("SALES", fake, RI);
            expect(fake.log.discardedDrafts).toEqual([]);
            expect(fake.log.initialData).toEqual([]);
            expect(fake.log.portalImports).toHaveLength(1);
        });

        it.each([
            { confirmPeriod: "10/2026" },
            { draftNotice: "Borrador sin presentar del período 12/2026 o 11/2026" },
            { draftNotice: "Borrador sin presentar del período 12/2026. CUIT 30-11111111-1" },
        ])("bloquea avisos ambiguos o inconsistentes %j", async variant => {
            const fake = arca({ portal: { otherDraft: "12/2026", ...variant } });
            expect(await failure(run("SALES", fake, { ...RI, initialData: none }))).toBe("ARCA_DRAFT_OTHER_PERIOD");
            expect(fake.log.discardedDrafts).toEqual([]);
            expect(fake.log.portalImports).toEqual([]);
        });

        it("conserva el borrador del mismo mes", async()=>{
            const fake=arca({portal:{otherDraft:"10/2026",draftExists:true,found:{ventas:1},books:{ventas:csv}}});
            await run("SALES",fake,RI);
            expect(fake.log.discardedDrafts).toEqual([]);
            expect(fake.log.portalImports).toHaveLength(1);
        });

        it("preserva un borrador sin período identificable", async()=>{
            const fake=arca({portal:{otherDraft:"??/2026"}});
            expect(await failure(run("SALES",fake,{...RI,initialData:none}))).toBe("ARCA_DRAFT_OTHER_PERIOD");
            expect(fake.log.voucherQueries).toEqual([]);
            expect(fake.log.discardedDrafts).toEqual([]);
        });

        it("sin datos iniciales guardados se detiene sin completar nada", async () => {
            const fake = arca({ portal: { found: { compras: 2 }, books: { compras: csv } } });
            expect(await failure(run("PURCHASES", fake, { ...RI, initialData: null }))).toBe("ARCA_INITIAL_DATA_REQUIRED");
            expect(fake.log.initialData).toEqual([]);
        });
    });

    describe("Mis Comprobantes de una sociedad representada monotributista", () => {
        const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);

        it("ventas: elige la sociedad, consulta el mes y entrega el archivo de emitidos", async () => {
            const fake = arca({ vouchers: { emitidos: zip } });
            const result = await run("SALES", fake);
            expect(result.empty).toBe(false);
            expect(result.files).toEqual([{ file: Buffer.from(zip).toString("base64"), format: "MIS_COMPROBANTES" }]);
            expect(fake.log.voucherQueries).toEqual([{ kind: "emitidos", range: "01/10/2026 - 31/10/2026", cuit: COMPANY }]);
        });

        it("compras: consulta los recibidos; sin comprobantes informa vacío", async () => {
            const fake = arca();
            expect(await run("PURCHASES", fake)).toEqual({ files: [], empty: true });
            expect(fake.log.voucherQueries).toEqual([{ kind: "recibidos", range: "01/10/2026 - 31/10/2026", cuit: COMPANY }]);
        });

        it("no consulta si ARCA muestra activa a otra persona", async () => {
            const fake = arca({ vouchers: { emitidos: zip }, activeOverride: ADMIN });
            expect(await failure(run("SALES", fake))).toBe("REPRESENTATION_REQUIRED");
            expect(steps()).toContain("[arca-sync] fail step=vouchers-confirm-taxpayer code=REPRESENTATION_REQUIRED");
            expect(fake.log.voucherQueries).toEqual([]);
        });

        it("no descarga si ARCA aplicó otro período", async () => {
            const fake = arca({ vouchers: { emitidos: zip }, appliedRangeOverride: "01/09/2026 - 30/09/2026" });
            expect(await failure(run("SALES", fake))).toBe("ARCA_PERIOD");
            expect(steps()).toContain("[arca-sync] fail step=vouchers-applied-period code=ARCA_PERIOD");
        });

        it("los registros no llevan CUIT, direcciones ni datos del archivo", async () => {
            await run("SALES", arca({ vouchers: { emitidos: zip } }));
            await failure(run("PERCEPTIONS", arca({ taxExports: { "767:Percepcion": syntheticTaxText([perception]) }, activeOverride: ADMIN })));
            for (const line of steps()) expect(line).not.toMatch(/\d{11}|https?:|\?|=.*=.*=/);
        });
    });
});

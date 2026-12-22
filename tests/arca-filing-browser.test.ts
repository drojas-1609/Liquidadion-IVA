import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import type { BrowserContext } from "playwright-core";
import { ArcaBrowserError } from "@/lib/arca-sync/browser";
import { loadFiling, type ArcaFilingTask } from "@/lib/arca-sync/filing-browser";
import { sealCredential } from "@/lib/arca-sync/credential-crypto";
import { fakeArca, type FakeArcaOptions } from "./_fixtures/fake-arca";

/** Carga del Libro IVA contra un ARCA simulado. Datos sintéticos. Mismo requisito de Chromium que arca-sync-browser. */
const ADMIN = "20111111112", COMPANY = "30222222223", KEY = "ab".repeat(32);
let executablePath: string | undefined;
beforeAll(async () => {
    if (process.env.ARCA_TEST_CHROMIUM) executablePath = process.env.ARCA_TEST_CHROMIUM;
    else if (process.platform === "linux") executablePath = await (await import("@sparticuz/chromium")).default.executablePath();
    if (executablePath && !existsSync(executablePath)) executablePath = undefined;
    vi.stubEnv("ARCA_CLIENT_CREDENTIAL_KEY", KEY);
}, 60_000);
afterAll(() => vi.unstubAllEnvs());
const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
afterEach(() => warn.mockClear());

const file = (name: string, text: string) => ({ name, content: Buffer.from(text).toString("base64") });
function task(extra: Partial<ArcaFilingTask> = {}): ArcaFilingTask {
    const scope = { clientId: "client", organizationId: "org", targetCuit: COMPANY };
    const envelope = sealCredential({ cuit: ADMIN, password: "clave-de-prueba" }, scope, Buffer.from(KEY, "hex"));
    return {
        cuit: COMPANY, clientId: "client", organizationId: "org", storedCredential: { targetCuit: COMPANY, envelope },
        year: 2026, month: 10, condition: "Responsable Inscripto", initialData: null,
        sales: { cbte: file("V.txt", "a\r\nb\r\n"), aliquots: file("VA.txt", "a"), records: 2 },
        salesTurIva: null, proration: null,
        purchases: { cbte: file("C.txt", "a\r\nb\r\nc\r\n"), aliquots: null, records: 3 },
        annexI: { contributions: "1000.50", computable: "73.04" }, art91: null,
        opening: { credit: file("CRED.csv", "x"), creditRestitution: null, debit: file("DEB.csv", "x"), debitRestitution: null },
        expected: { debit: "1210.00", credit: "483.04" }, ...extra,
    };
}
function arca(filing: NonNullable<FakeArcaOptions["portal"]>["filing"] = {}, portal: FakeArcaOptions["portal"] = {}) {
    return fakeArca({ loginCuit: ADMIN, loginName: "ADMINISTRADOR DE PRUEBA", represented: [{ cuit: COMPANY, name: "SOCIEDAD DE PRUEBA S. A. S." }],
        portal: { draftExists: true, ...portal, filing: { debit: "1.210,00", credit: "483,04", ...filing } } });
}
const run = (fake: ReturnType<typeof fakeArca>, extra: Partial<ArcaFilingTask> = {}, prepare?: (context: BrowserContext) => unknown) =>
    loadFiling(task(extra), { executablePath, prepareContext: async (context) => { await fake.install(context); await prepare?.(context); } });
const failure = (promise: Promise<unknown>) => promise.then(() => "sin error", (error) => error instanceof ArcaBrowserError ? error.code : `otro: ${String(error)}`);

describe.skipIf(process.platform !== "linux" && !process.env.ARCA_TEST_CHROMIUM)("carga del Libro IVA hasta la vista previa", { timeout: 90_000 }, () => {
    it("carga los libros, las contribuciones y la apertura, coteja los totales y no presenta", async () => {
        const fake = arca();
        const result = await run(fake);
        expect(result.lines).toEqual([
            { label: "Comprobantes de ventas", app: "2", arca: "2", ok: true },
            { label: "Comprobantes de compras", app: "3", arca: "3", ok: true },
            { label: "Total del Débito Fiscal", app: "1210.00", arca: "1210.00", ok: true, money: true },
            { label: "Total del Crédito Fiscal", app: "483.04", arca: "483.04", ok: true, money: true },
        ]);
        const options = { keep: "Reemplazar el comprobante previamente incluído por el que se está importando", currency: "Los Importes están expresados en Pesos Argentinos" };
        expect(fake.log.uploads).toEqual([
            { screen: "ventas", files: ["V.txt", "VA.txt"], ...options }, { screen: "compras", files: ["C.txt"], ...options },
            { screen: "verInfoAdicionalCreditoFiscal.do", files: ["CRED.csv"] }, { screen: "verInfoAdicionalDebitoFiscal.do", files: ["DEB.csv"] },
        ]);
        expect(fake.log.adjustments).toEqual([["1000.50", "73.04"], ["", ""]]);
        expect(Buffer.from(result.screenshot, "base64").subarray(0, 2).toString("hex")).toBe("ffd8");
        expect(fake.log.filed).toEqual([]);
    });

    it("carga las ventas TurIVA en su pestaña y el prorrateo global, y coteja el computable que calcula ARCA", async () => {
        const proration = { direct: "0.00", prorated: "400.50", global: "400.50", nonComputable: "99.50", restitute: "10.00" };
        const extra = { salesTurIva: { cbte: file("T.txt", "a\r\n"), aliquots: file("TA.txt", "a"), records: 1 }, proration };
        const fake = arca({ computableGlobal: "400.5" });
        const result = await run(fake, extra);
        expect(result.lines.map((l) => [l.label, l.arca, l.ok])).toEqual([
            ["Comprobantes de ventas", "2", true], ["Ventas por TurIVA", "1", true], ["Comprobantes de compras", "3", true],
            ["Crédito Fiscal Computable Global", "400.50", true], ["Total del Débito Fiscal", "1210.00", true], ["Total del Crédito Fiscal", "483.04", true],
        ]);
        expect(fake.log.uploads.slice(0, 3).map((u) => [u.screen, u.files])).toEqual([["ventas", ["V.txt", "VA.txt"]], ["turiva", ["T.txt", "TA.txt"]], ["compras", ["C.txt"]]]);
        expect(fake.log.proration).toEqual([["", "400.50", "", "99.50", "10.00"]]);
        expect(fake.log.filed).toEqual([]);
        const other = await run(arca({ computableGlobal: "400.51" }), extra);
        expect(other.lines[3]).toMatchObject({ arca: "400.51", ok: false });
    });

    it("el bloqueo anula un clic en «Finalizar registración y continuar»", async () => {
        const fake = arca();
        let clicked = 0;
        // El clic sale de la propia página al cargar la vista previa: no compite con el cierre del navegador.
        await run(fake, {}, async (context) => {
            context.on("console", (message) => { if (message.text() === "clic-finalizar") clicked++; });
            await context.addInitScript(() => document.addEventListener("DOMContentLoaded", () => {
                const button = [...document.querySelectorAll("button")].find((b) => /finalizar/i.test(b.textContent ?? ""));
                if (button) { button.click(); console.log("clic-finalizar"); }
            }));
        });
        expect(clicked).toBe(1);
        expect(fake.log.filed).toEqual([]);
    });

    it("informa la diferencia de totales sin corregir nada", async () => {
        const { lines } = await run(arca({ credit: "483,05" }));
        expect(lines.filter((l) => !l.ok)).toEqual([{ label: "Total del Crédito Fiscal", app: "483.04", arca: "483.05", ok: false, money: true }]);
    });

    it("si ARCA tiene comprobantes que la app no tiene, se detiene antes de la apertura", async () => {
        const fake = arca({ extra: { compras: 1 } });
        const { lines } = await run(fake);
        expect(lines.at(-1)).toEqual({ label: "Comprobantes de compras", app: "3", arca: "4", ok: false });
        expect(fake.log.uploads.map((u) => u.screen)).toEqual(["ventas", "compras"]);
    });

    it.each(["book", "csv"] as const)("un archivo rechazado (%s) detiene la carga", async (reject) => {
        expect(await failure(run(arca({ reject })))).toBe("ARCA_FILING_REJECTED");
    });

    it("no toca una declaración que no es el borrador original", async () => {
        const fake = arca({ state: "Rectificativa 1 - Borrador" });
        expect(await failure(run(fake))).toBe("ARCA_FILING_NOT_ORIGINAL");
        expect(fake.log.uploads).toEqual([]);
    });

    it("nunca descarta el borrador de otro período, aun con datos iniciales", async () => {
        const fake = arca({}, { draftExists: false, otherDraft: "11/2026" });
        const initialData = { nonTaxedOrExempt: false, creditComputation: null, definitiveImports: false, serviceImports: false, turiva: false, usedGoods: false };
        expect(await failure(run(fake, { initialData }))).toBe("ARCA_DRAFT_OTHER_PERIOD");
        expect(fake.log.discardedDrafts).toEqual([]);
    });

    it("los registros no llevan CUIT, direcciones ni importes", async () => {
        await failure(run(arca({ reject: "csv" })));
        for (const call of warn.mock.calls) expect(String(call[0])).not.toMatch(/\d{11}|https?:|\d[.,]\d{2}\b/);
    });
});

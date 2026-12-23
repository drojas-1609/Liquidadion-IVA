import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import type { BrowserContext } from "playwright-core";
import { ArcaBrowserError } from "@/lib/arca-sync/browser";
import { downloadReceipts, loadFiling, type ArcaFilingTask, type FilingReceipt, type SubmissionHooks } from "@/lib/arca-sync/filing-browser";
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

    it("un libro rechazado detiene la carga", async () => {
        expect(await failure(run(arca({ reject: "book" })))).toBe("ARCA_FILING_REJECTED");
    });

    it("un archivo de la apertura rechazado detiene la carga y muestra el motivo de ARCA, sin registrarlo", async () => {
        const fake = arca({ reject: "csv" });
        const { lines, screenshot } = await run(fake);
        expect(lines.at(-1)).toEqual({ label: "CRED.csv", app: "Enviado", arca: "Archivo inválido Fila 2 - Campo 6: Débito fiscal facturado inválido", ok: false });
        expect(screenshot).not.toBe("");
        expect(fake.log.uploads.at(-1)?.files).toEqual(["CRED.csv"]);
        expect(fake.log.filed).toEqual([]);
        expect(JSON.stringify(warn.mock.calls)).not.toContain("Campo 6");
    });

    it("si ARCA no responde al recargar el libro ya importado, vuelve a pedirlo sin importar de nuevo", async () => {
        const fake = arca();
        let visits = 0;
        const result = await run(fake, {}, (context) => context.route(/verVentas\.do/, (route) => {
            // La segunda visita es la recarga posterior a la importación: queda sin respuesta.
            if (++visits !== 2) return route.fallback();
        }));
        expect(visits).toBe(3);
        expect(result.lines.every((line) => line.ok)).toBe(true);
        expect(fake.log.uploads.filter((u) => u.screen === "ventas")).toHaveLength(1);
        expect(fake.log.filed).toEqual([]);
    });

    it("si ARCA no termina de procesar el libro, se detiene y registra sólo el estado", async () => {
        const fake = arca({ reject: "slow" });
        expect(await failure(run(fake))).toBe("ARCA_TIMEOUT_UPLOAD");
        expect(fake.log.uploads.map((u) => u.screen)).toEqual(["ventas"]);
        expect(fake.log.filed).toEqual([]);
        const logged = warn.mock.calls.flat().join(" ");
        expect(logged).toContain("import pending file=true state=procesando");
        expect(logged).not.toContain(COMPANY);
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

    describe("presentación completa confirmada: Libro IVA y declaración", () => {
        const none = { file: null, count: 0, total: "0.00" };
        const declaration = {
            retentions: none, perceptions: { file: file("F2051_PERCEPCIONES.csv", "x"), count: 1, total: "1500.25" }, customs: none, taxesTotal: "1500.25",
            previousFreeBalance: "250.10", previousTechnicalBalance: "0.00", technicalReduction: "0.00", technicalBalanceArca: "726.96", technicalBalanceInFavor: "0.00",
            balanceToPay: "0.00", freeBalanceInFavor: "1023.39",
        };
        const rows = (free = "1.023,39"): Array<[string, string]> => [
            ["Total del débito fiscal del período", "1.210,00"], ["Total del crédito fiscal del período", "483,04"],
            ["Saldo técnico a favor del contribuyente del período anterior", "0,00"], ["Saldo técnico a favor de ARCA", "726,96"], ["Saldo técnico a favor de ARCA", "726,96"],
            ["Saldo a favor de libre disponibilidad del período anterior neto de usos", "250,10"], ["Total retenciones y percepciones en el período", "1.500,25"],
            ["Saldo de libre disponibilidad a favor del contribuyente del período", free],
        ];
        const submit = async (filing: Parameters<typeof arca>[0] = {}, reserve: boolean | "BOOK" = true, extra: Partial<ArcaFilingTask> = {}, receipt?: SubmissionHooks["receipt"]) => {
            const fake = arca({ declaration: { imported: "1.500,25", rows: rows() }, ...filing });
            const steps: string[] = [];
            const outcome = await loadFiling(task({ declaration, ...extra }), { executablePath, prepareContext: async (context) => { await fake.install(context); } }, {
                reserve: async (target, lines) => {
                    expect(lines.every((l) => l.ok)).toBe(true);
                    steps.push(`reserva ${target}:${fake.log.filed.length}${fake.log.presented.length}`);
                    return reserve === true || reserve === target;
                },
                submitted: async (target) => { steps.push(`presentado ${target}:${fake.log.filed.length}${fake.log.presented.length}`); },
                receipt,
            }).then((result) => ({ result, error: null }), (error) => ({ result: null, error: error instanceof ArcaBrowserError ? error.code : String(error) }));
            return { ...outcome, log: fake.log, steps };
        };

        it("después de presentar guarda el acuse, el formulario y el acuse del Libro", async () => {
            const saved: FilingReceipt[] = [];
            const { error, log, steps } = await submit({}, true, {}, async (r) => { saved.push(r); });
            expect(error).toBeNull();
            expect(saved.map((r) => [r.kind, r.transaction])).toEqual([["F2051", "900000001"], ["FORM", "900000002"], ["BOOK", "900000003"], ["BOOKFORM", "900000003"], ["BOOKVIEW", "900000003"]]);
            for (const r of saved) expect(Buffer.from(r.content, "base64").toString("latin1", 0, 5)).toBe("%PDF-");
            expect(steps.at(-1)).toBe("presentado F2051:11");
            expect([log.filed, log.presented]).toEqual([["202610"], ["202610"]]);
        });

        const listed = async (filing: Parameters<typeof arca>[0] = {}) => {
            const fake = arca(filing), saved: FilingReceipt[] = [];
            await downloadReceipts(task(), { executablePath, prepareContext: async (context) => { await fake.install(context); } }, async (r) => { saved.push(r); });
            return { saved: saved.map((r) => [r.kind, r.transaction]), log: fake.log };
        };

        it("de lo ya presentado baja los comprobantes de la original del período, sin tocar VEP ni rectificar", async () => {
            const { saved, log } = await listed();
            expect(saved).toEqual([["F2051", "900000001"], ["FORM", "900000002"], ["BOOK", "900000003"], ["BOOKFORM", "900000003"], ["BOOKVIEW", "900000003"]]);
            expect([log.filed, log.presented, log.uploads]).toEqual([[], [], []]);
        });

        it("con la clave del propio contribuyente espera a que Portal IVA termine de iniciar", async () => {
            const fake = fakeArca({ loginCuit: COMPANY, loginName: "SOCIEDAD DE PRUEBA S. A. S.", represented: [], portal: { draftExists: true } }), saved: string[] = [];
            const envelope = sealCredential({ cuit: COMPANY, password: "clave-de-prueba" }, { clientId: "client", organizationId: "org", targetCuit: COMPANY }, Buffer.from(KEY, "hex"));
            const own = task({ storedCredential: { targetCuit: COMPANY, envelope } });
            await downloadReceipts(own, { executablePath, prepareContext: async (context) => { await fake.install(context); } }, async (r) => { saved.push(r.kind); });
            expect(saved).toEqual(["F2051", "FORM", "BOOK", "BOOKFORM", "BOOKVIEW"]);
            // Con los de la declaración ya guardados va directo al Libro.
            const again: string[] = [];
            await downloadReceipts(own, { executablePath, prepareContext: async (context) => { await fake.install(context); } }, async (r) => { again.push(r.kind); }, ["F2051", "FORM"]);
            expect(again).toEqual(["BOOK", "BOOKFORM", "BOOKVIEW"]);
        });

        it("si la fila no tiene los cuatro íconos conocidos no adivina: omite los de la declaración", async () => {
            const { saved, log } = await listed({ declaration: { noVep: true } });
            expect(saved).toEqual([["BOOK", "900000003"], ["BOOKFORM", "900000003"], ["BOOKVIEW", "900000003"]]);
            expect(log.presented).toEqual([]);
        });

        it("un acuse ajeno o que no se pudo guardar se omite: lo presentado no cambia ni se repite", async () => {
            const saved: string[] = [];
            const { result, error, log } = await submit({ declaration: { imported: "1.500,25", rows: rows(), receiptCuit: ADMIN } }, true, {}, async (r) => {
                if (r.kind === "FORM") throw new Error("RECEIPT_REJECTED");
                saved.push(r.kind);
            });
            expect(error).toBeNull();
            expect(result?.lines.every((l) => l.ok)).toBe(true);
            expect(saved).toEqual(["BOOK", "BOOKFORM", "BOOKVIEW"]);
            expect([log.filed, log.presented]).toEqual([["202610"], ["202610"]]);
        });

        it("si todo coincide presenta el Libro y después la declaración, un solo clic reservado cada uno", async () => {
            const { result, error, log, steps } = await submit();
            expect(error).toBeNull();
            expect(steps).toEqual(["reserva BOOK:00", "presentado BOOK:10", "reserva F2051:10", "presentado F2051:11"]);
            expect(log.presented).toEqual(["202610"]);
            expect(log.filed).toEqual(["202610"]);
            expect(log.declaration).toEqual(["csv:F2051_PERCEPCIONES.csv", "saldo:250,10"]);
            expect(result!.lines.filter((l) => !l.ok)).toEqual([]);
            expect(result!.lines.slice(4).map((l) => [l.label, l.arca])).toEqual([
                ["Retenciones", "0.00"], ["Percepciones impositivas", "1500.25"], ["Débito fiscal de la declaración", "1210.00"], ["Crédito fiscal de la declaración", "483.04"],
                ["Saldo técnico anterior", "0.00"], ["Reducción del saldo técnico (Ley 27.618, art. 12)", "0.00"], ["Saldo técnico a favor de ARCA", "726.96"], ["Saldo técnico a favor del contribuyente", "0.00"], ["Libre disponibilidad anterior", "250.10"],
                ["Retenciones y percepciones del período", "1500.25"], ["Saldo de impuesto a favor de ARCA", "0.00"], ["Libre disponibilidad a favor", "1023.39"],
            ]);
        });

        it("si ARCA ya tiene las percepciones y el saldo, no los toca", async () => {
            const { log, result } = await submit({ declaration: { perceptions: "1.500,25", freeBalance: "250,10", rows: rows() } });
            expect(log.declaration).toEqual([]);
            expect(result!.lines.every((l) => l.ok)).toBe(true);
        });

        it("si ARCA guarda el saldo y no sale de la pantalla, sigue y presenta", async () => {
            const { log, result } = await submit({ declaration: { perceptions: "1.500,25", freeStays: true, rows: rows() } });
            expect(log.declaration).toEqual(["saldo:250,10"]);
            expect(result!.lines.every((line) => line.ok)).toBe(true);
        });

        it("no presenta si el cotejo difiere ni si el servidor no reserva el clic", async () => {
            const different = await submit({ credit: "483,05" });
            expect([different.log.filed, different.steps, different.result!.lines.at(-1)!.ok]).toEqual([[], [], false]);
            const refused = await submit({}, false);
            expect([refused.log.filed, refused.error]).toEqual([[], "ARCA_FILING_CHANGED"]);
        });

        it("no presenta si la apertura del débito no coincide con los comprobantes, aunque el IVA coincida", async () => {
            const { result, log, steps } = await submit({ openingTotals: { own: "1.500,00", books: "1.400,00" } });
            expect(result!.lines.filter((l) => !l.ok)).toEqual([{ label: "Apertura del Débito Fiscal (ingresado / comprobantes)", app: "1.500,00", arca: "1.400,00", ok: false }]);
            expect([steps, log.filed]).toEqual([[], []]);
            // Un cuadro viejo no frena: se recarga la pantalla antes de decidir.
            expect((await submit({ openingTotals: { own: "1.500,00", books: "1.500,00", stale: true } })).log.filed).toEqual(["202610"]);
        });

        it("si ARCA no confirma, no repite el clic ni lo informa como presentado", async () => {
            const { log, steps, error } = await submit({ submit: "stuck" });
            expect(log.filed).toEqual(["202610"]);
            expect(steps).toEqual(["reserva BOOK:00"]);
            expect(log.presented).toEqual([]);
            expect(error).toBe("ARCA_TIMEOUT_SUBMIT");
        });

        it("informa percepciones descartadas por ARCA, un saldo no admitido y una determinación distinta", async () => {
            const { result, log } = await submit({ declaration: { imported: "1.400,00", freeLimit: "100,00", rows: rows("1.500,25") } });
            expect(result!.lines.filter((l) => !l.ok).map((l) => [l.label, l.arca])).toEqual([
                ["Percepciones impositivas", "1400.00"], ["Libre disponibilidad admitida por ARCA", "100.00"], ["Libre disponibilidad a favor", "1500.25"],
            ]);
            expect(log.declaration).toEqual(["csv:F2051_PERCEPCIONES.csv"]);
            expect(log.presented).toEqual([]);
        });

        it("adjunta el archivo aunque «Adjuntar» no sea un botón ni haya un campo en el diálogo", async () => {
            const { error, log } = await submit({ declaration: { attach: "late", imported: "1.500,25", rows: rows() } });
            expect([error, log.declaration[0], log.presented]).toEqual([null, "csv:F2051_PERCEPCIONES.csv", ["202610"]]);
        });

        it("sale de percepciones y vuelve a entrar después de importar: ARCA puede mostrar el total viejo", async () => {
            const { result, log } = await submit({ declaration: { perceptions: "178,51", imported: "1.500,25", stale: true, rows: rows() } });
            expect(result!.lines.find((l) => l.label === "Percepciones impositivas")).toMatchObject({ app: "1500.25", arca: "1500.25", ok: true });
            expect([log.declaration[0], log.presented]).toEqual(["csv:F2051_PERCEPCIONES.csv", ["202610"]]);
        });

        const ready = { perceptions: "1.500,25", freeBalance: "250,10" };
        it("un centavo de diferencia o un importe que la app no calcula dejan la declaración en borrador", async () => {
            for (const [changed, label] of [[rows("1.023,40"), "Libre disponibilidad a favor"], [[...rows(), ["Pagos a cuenta", "0,01"]] as Array<[string, string]>, "Otro importe que ARCA suma y la app no"]] as const) {
                const { result, log, steps } = await submit({ declaration: { ...ready, rows: changed } });
                expect(result!.lines.filter((l) => !l.ok).map((l) => l.label)).toEqual([label]);
                expect([log.presented, steps.length]).toEqual([[], 2]);
            }
        });

        it("si ARCA reduce el saldo técnico y la ficha no lo tiene, nombra la diferencia y no presenta", async () => {
            const { result, log } = await submit({ declaration: { ...ready, rows: [...rows(), ["Reducción del saldo técnico - BENEFICIO A PEQUEÑOS CONTRIBUYENTES CUMPLIDORES - Art 12.", "40,92"]] } });
            expect(result!.lines.filter((l) => !l.ok)).toEqual([{ label: "Reducción del saldo técnico (Ley 27.618, art. 12)", app: "0.00", arca: "40.92", ok: false, money: true }]);
            expect(log.presented).toEqual([]);
        });

        it("con la misma reducción del saldo técnico en la app y en ARCA, presenta", async () => {
            const { result, log } = await submit({ declaration: { ...ready, rows: [...rows(), ["Reducción del saldo técnico - BENEFICIO A PEQUEÑOS CONTRIBUYENTES CUMPLIDORES - Art 12.", "40,92"]] } }, true,
                { declaration: { ...declaration, technicalReduction: "40.92" } });
            expect(result!.lines.every((l) => l.ok)).toBe(true);
            expect(log.presented).toEqual(["202610"]);
        });

        it.each([true, "popup"] as const)("retoma la declaración en borrador sin volver a tocar el Libro (%s)", async (draft) => {
            const { result, error, log, steps } = await submit({ declaration: { ...ready, rows: rows(), draft } }, true, { resume: true });
            expect([error, log.filed, log.presented, steps]).toEqual([null, [], ["202610"], ["reserva F2051:00", "presentado F2051:01"]]);
            expect(result!.lines[0].label).toBe("Retenciones");
        });

        it("si una pantalla de la declaración no responde, muestra cuál con su captura y no presenta", async () => {
            const { result, error, log, steps } = await submit({ declaration: { ...ready, rows: rows(), hang: true } });
            expect([error, log.presented, steps.at(-1)]).toEqual([null, [], "presentado BOOK:10"]);
            expect(result!.lines.at(-1)).toEqual({ label: "Pantalla de la declaración en ARCA", app: "Completa", arca: "No terminó de responder (#/declaracion.container)", ok: false });
            expect(result!.screenshot).not.toBe("");
        });

        it("no presenta la declaración si la vista previa cambió o si el servidor no reserva su clic", async () => {
            const changed = await submit({ declaration: { ...ready, rows: rows(), previewRows: rows("1.023,38") } });
            expect([changed.error, changed.log.presented, changed.steps.length]).toEqual(["ARCA_FILING_CHANGED", [], 2]);
            const refused = await submit({ declaration: { ...ready, rows: rows() } }, "BOOK");
            expect([refused.error, refused.log.presented, refused.steps.length]).toEqual(["ARCA_FILING_CHANGED", [], 3]);
        });

        it("si ARCA no confirma la declaración, no repite el clic ni la informa como presentada", async () => {
            const { error, log, steps } = await submit({ declaration: { ...ready, rows: rows(), present: "stuck" } });
            expect([error, log.presented, steps.at(-1)]).toEqual(["ARCA_TIMEOUT_DECLARE", ["202610"], "reserva F2051:10"]);
        });

        it("no toca una declaración que no es el borrador original", async () => {
            const { error, log, steps } = await submit({ declaration: { state: "Rectificativa 1 - Borrador" } });
            expect([error, log.declaration, steps.length]).toEqual(["ARCA_FILING_NOT_ORIGINAL", [], 2]);
        });
    });
});

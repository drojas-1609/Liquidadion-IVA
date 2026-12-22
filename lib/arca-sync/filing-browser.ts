import type { BrowserContext, Page } from "playwright-core";
import {
    atStage, dashedCuit, fail, markMutated, observe, openLedger, openService, runInArca, selectRepresentedClient, traceStep, verifySession,
    type ArcaDownloadOptions, type ArcaPortalTask,
} from "./browser";
import type { FilingLine } from "./filing-plan";

/**
 * Carga del Libro IVA en el borrador del Portal IVA (PRE-01, etapa 1), hasta la
 * VISTA PREVIA. Pantallas relevadas el 21/12/2026: docs/presentacion-iva/README.md.
 *
 * NUNCA presenta: «Finalizar registración y continuar» presenta el Libro IVA
 * sin otra confirmación. Este módulo no la busca y además instala un bloqueo de
 * clics sobre esos botones. Tampoco elimina comprobantes del borrador: si sobra
 * o falta alguno, se detiene e informa la diferencia.
 */
export interface FilingFile { name: string; content: string }
export interface FilingBook { cbte: FilingFile; aliquots: FilingFile | null; records: number }
export interface FilingAdjustment { contributions: string; computable: string }
/** Campos de «CF Computable Global», con punto decimal. «Global» lo calcula ARCA y se coteja. */
export interface FilingProration { direct: string; prorated: string; global: string; nonComputable: string; restitute: string }
export interface ArcaFilingTask extends ArcaPortalTask {
    sales: FilingBook | null;
    /** Pestaña «Ventas por TurIVA». */
    salesTurIva: FilingBook | null;
    purchases: FilingBook | null;
    proration: FilingProration | null;
    annexI: FilingAdjustment | null;
    art91: FilingAdjustment | null;
    /** En el orden de las pantallas de ARCA; null: el paquete no trae ese archivo. */
    opening: { credit: FilingFile | null; creditRestitution: FilingFile | null; debit: FilingFile | null; debitRestitution: FilingFile | null };
    /** Totales que debe mostrar la vista previa, con punto decimal. */
    expected: { debit: string; credit: string };
}
export interface ArcaFilingResult { lines: FilingLine[]; screenshot: string }

const upload = (file: FilingFile, mimeType: string) => ({ name: file.name, mimeType, buffer: Buffer.from(file.content, "base64") });
const at = (path: string) => (url: URL) => url.origin === "https://liva.afip.gob.ar" && url.pathname.endsWith(`/${path}`);

/** Botón o enlace visible por su rótulo completo (ARCA usa ambos y los muestra en mayúsculas por estilo). */
const control = (page: Page, name: RegExp) => page.locator('a,button,[role="button"]').filter({ hasText: name }).filter({ visible: true }).first();
const dialogOf = (page: Page, title: RegExp) => page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: title }) }).filter({ visible: true });

async function proceed(page: Page, step: string, name: RegExp, path: string) {
    await traceStep(step, () => control(page, name).click());
    // «Calculando Totales y Subtotales…» se interpone antes de cada pantalla de la apertura.
    await traceStep(`${step}-wait`, () => observe(page, "OPENING", (timeout) => page.waitForURL(at(path), { timeout, waitUntil: "domcontentloaded" })));
    await verifySession(page);
}

async function verifyDraft(page: Page, task: ArcaFilingTask) {
    const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    if (!new RegExp(`representando\\s+a\\s*:[^\\[]*\\[\\s*(?:CUIT\\s*:?\\s*)?(?:${task.cuit}|${dashedCuit(task.cuit)})\\s*\\]`, "i").test(text)) fail("REPRESENTATION_REQUIRED", "filing-taxpayer");
    if (!text.includes(`${String(task.month).padStart(2, "0")}/${task.year}`)) fail("ARCA_PERIOD", "filing-period");
    if (!/original\s*-\s*borrador/i.test(text)) fail("ARCA_FILING_NOT_ORIGINAL", "filing-original-draft");
}

async function chooseOption(page: Page, dialog: ReturnType<typeof dialogOf>, label: RegExp, step: string) {
    // Selectores con estilo propio: el <select> real está oculto.
    const option = dialog.locator("select option").filter({ hasText: label });
    if (await option.count() !== 1) fail("ARCA_PAGE", step);
    const text = (await option.textContent())!.trim();
    await traceStep(step, () => dialog.locator("select").filter({ has: page.locator("option").filter({ hasText: label }) }).selectOption({ label: text }, { force: true }));
}

async function bookTotal(page: Page) {
    const info = page.getByText(/registros.* de un total de [\d.]+/i).filter({ visible: true }).first();
    await traceStep("filing-book-total", () => info.waitFor());
    return Number(/total de ([\d.]+)/i.exec(await info.innerText())![1].replaceAll(".", ""));
}

async function loadBook(page: Page, book: FilingBook) {
    await traceStep("filing-open-import", () => page.getByRole("button", { name: "Importar", exact: true }).first().click());
    await traceStep("filing-import-files", () => page.getByRole("link", { name: /importar archivos/i }).click());
    const dialog = dialogOf(page, /^importar archivos$/i);
    await traceStep("filing-import-dialog", () => dialog.waitFor());
    const inputs = dialog.locator('input[type="file"]');
    if (await inputs.count() !== 2) fail("ARCA_PAGE", "filing-import-inputs");
    await inputs.nth(0).setInputFiles(upload(book.cbte, "text/plain"));
    if (book.aliquots) await inputs.nth(1).setInputFiles(upload(book.aliquots, "text/plain"));
    await chooseOption(page, dialog, /reemplazar el comprobante/i, "filing-import-replace");
    await chooseOption(page, dialog, /pesos argentinos/i, "filing-import-currency");
    markMutated();
    await traceStep("filing-import-start", () => dialog.getByRole("button", { name: "Importar", exact: true }).click());
    // El aviso confirma que la primera fila del historial es la de esta importación.
    await traceStep("filing-import-sent", () => page.getByText(/^archivos enviados$/i).waitFor());
    const history = dialogOf(page, /historial de importaciones/i);
    await traceStep("filing-import-history", () => history.waitFor());
    await traceStep("filing-import-processed", () => observe(page, "UPLOAD", async (timeout) => {
        const until = Date.now() + timeout;
        for (;;) {
            const row = await history.locator("tbody tr").first().innerText();
            if (/error|rechaz/i.test(row)) fail("ARCA_FILING_REJECTED", "filing-import-state");
            if (/importaci[oó]n de archivo/i.test(row) && /procesada/i.test(row)) return;
            if (Date.now() >= until) throw Object.assign(new Error("ARCA_WAIT_LIMIT"), { name: "TimeoutError" });
            await page.waitForTimeout(1500);
            await history.getByRole("button", { name: /^actualizar$/i }).click();
        }
    }));
    await page.reload({ waitUntil: "domcontentloaded" });
    await verifySession(page);
}

/** Pestaña «CF Computable Global» del Libro Compras (relevada el 21/12/2026). */
async function loadProration(page: Page, p: FilingProration, lines: FilingLine[]) {
    await proceed(page, "filing-proration-open", /^\s*cf computable global\s*$/i, "verComprasCreditoFiscalComputableGlobal.do");
    const field = (label: RegExp) => page.locator("div,p,section").filter({ has: page.locator("label").filter({ hasText: label }) }).last().locator("input").first();
    const fields = [
        [/computable con asignaci[oó]n directa/i, p.direct], [/computable determinado por prorrateo/i, p.prorated],
        [/no computable global/i, p.nonComputable], [/computable a restituir/i, p.restitute],
    ] as const;
    for (const [label, amount] of fields) {
        const input = field(label);
        await traceStep("filing-proration-field", () => input.waitFor());
        await input.fill(amount === "0.00" ? "" : amount);
        if (Number(await input.inputValue() || 0) !== Number(amount)) fail("ARCA_PAGE", "filing-proration-value");
    }
    await save(page, "filing-proration-save");
    const shown = (await field(/^\s*importe cr[eé]dito fiscal computable global\s*$/i).inputValue()).trim();
    if (!/^\d{1,15}(\.\d{1,2})?$/.test(shown)) fail("ARCA_PAGE", "filing-proration-global");
    const global = Number(shown).toFixed(2);
    lines.push({ label: "Crédito Fiscal Computable Global", app: p.global, arca: global, ok: global === p.global, money: true });
    await proceed(page, "filing-proration-back", /^\s*libro compras\s*$/i, "verCompras.do");
}

async function save(page: Page, step: string) {
    markMutated();
    await traceStep(step, () => control(page, /^\s*guardar\s*$/i).click());
    await traceStep(`${step}-done`, () => control(page, /^\s*guardado\s*$/i).waitFor());
}

async function loadAdjustments(page: Page, task: ArcaFilingTask) {
    await proceed(page, "filing-adjust-open", /^\s*ajustes al cr[eé]dito fiscal\s*$/i, "verAjustesCredito.do");
    const rows = [[/anexo i ley\s+27\.541/i, task.annexI], [/art\. 91 ley\s+27\.467/i, task.art91]] as const;
    const visible = page.locator("tr").filter({ hasText: rows[0][0] }).filter({ visible: true });
    if (!await visible.count()) await traceStep("filing-adjust-expand", () => page.getByText("Crédito Fiscal por Contribuciones a la Seguridad Social", { exact: true }).click());
    for (const [label, value] of rows) {
        if (!value) continue;
        const inputs = page.locator("tr").filter({ hasText: label }).filter({ visible: true }).locator("input:visible");
        await traceStep("filing-adjust-row", () => inputs.first().waitFor());
        if (await inputs.count() !== 2) fail("ARCA_PAGE", "filing-adjust-inputs");
        for (const [i, amount] of [value.contributions, value.computable].entries()) {
            await inputs.nth(i).fill(amount);
            if (Number(await inputs.nth(i).inputValue()) !== Number(amount)) fail("ARCA_PAGE", "filing-adjust-value");
        }
    }
    await save(page, "filing-adjust-save");
    await proceed(page, "filing-adjust-back", /^\s*volver\s*$/i, "menuAjustes.jsp");
}

async function loadOpening(page: Page, file: FilingFile | null) {
    if (!file) return;
    await traceStep("filing-csv-open", () => control(page, /^\s*importar csv/i).click());
    const dialog = dialogOf(page, /^importar csv$/i);
    await traceStep("filing-csv-dialog", () => dialog.waitFor());
    await dialog.locator('input[type="file"]').setInputFiles(upload(file, "text/csv"));
    await traceStep("filing-csv-start", () => dialog.getByRole("button", { name: "Importar", exact: true }).click());
    const outcome = page.getByText(/datos importados correctamente/i).or(page.getByText(/\b(?:error|inv[aá]lid[oa]|rechazad[oa])\b/i)).filter({ visible: true }).first();
    await traceStep("filing-csv-result", () => outcome.waitFor());
    if (!/datos importados correctamente/i.test(await outcome.innerText())) fail("ARCA_FILING_REJECTED", "filing-csv-rejected");
    await save(page, "filing-csv-save");
}

/** Importe de ARCA («1.162.791,06») con punto decimal; null si la fila no está. */
async function previewAmount(page: Page, label: string) {
    const row = page.locator("tr").filter({ has: page.getByText(label, { exact: true }) });
    if (await row.count() !== 1) fail("ARCA_PAGE", "filing-preview-row");
    const text = (await row.locator("td").last().innerText()).replace(/[$\s]/g, "");
    if (!/^-?\d{1,3}(\.\d{3})*,\d{2}$/.test(text)) fail("ARCA_PAGE", "filing-preview-amount");
    return text.replaceAll(".", "").replace(",", ".");
}

async function load(context: BrowserContext, portal: Page, task: ArcaFilingTask, loginCuit: string, ledgerTimeout: number): Promise<ArcaFilingResult> {
    // Última barrera: en el Libro IVA y el F.2051 ningún clic llega a un botón que presente.
    await context.addInitScript(() => /^(liva|siapweb-f2051)/.test(location.hostname) && document.addEventListener("click", (event) => {
        const target = (event.target as Element | null)?.closest?.("a,button,input,[role=button]");
        const text = `${target?.textContent ?? ""} ${(target as HTMLInputElement | null)?.value ?? ""}`;
        if (/finalizar registraci|\bpresentar\b/i.test(text)) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true));
    const page = await atStage("SERVICE", () => openService(context, portal, "Portal IVA"));
    await atStage("REPRESENTATION", () => selectRepresentedClient(page, task, loginCuit));
    page.setDefaultTimeout(ledgerTimeout);
    // Nunca descarta el borrador de otro período para hacer lugar a la carga.
    await atStage("LEDGER", () => openLedger(page, { ...task, keepDrafts: "ALL", originalOnly: true }));

    const lines: FilingLine[] = [];
    const result = async (): Promise<ArcaFilingResult> => ({
        lines, screenshot: (await page.screenshot({ fullPage: true, type: "jpeg", quality: 60 })).toString("base64"),
    });
    const complete = await atStage("UPLOAD", async () => {
        const sales = page.locator('a[href*="verVentas.do"]').filter({ visible: true }).first();
        await traceStep("filing-open-sales", () => sales.click());
        await traceStep("filing-wait-sales", () => page.waitForURL(at("verVentas.do"), { waitUntil: "domcontentloaded" }));
        await verifySession(page);
        await verifyDraft(page, task);
        for (const [label, book] of [["Comprobantes de ventas", task.sales], ["Comprobantes de compras", task.purchases]] as const) {
            if (label === "Comprobantes de compras") await proceed(page, "filing-to-purchases", /^\s*continuar al libro compras\s*$/i, "verCompras.do");
            if (book) await loadBook(page, book);
            const app = book?.records ?? 0, arca = await bookTotal(page);
            lines.push({ label, app: String(app), arca: String(arca), ok: app === arca });
            if (app !== arca) return false;
            if (label === "Comprobantes de ventas" && task.salesTurIva) {
                await traceStep("filing-turiva-tab", () => control(page, /^\s*ventas por turiva\s*$/i).click());
                // La pestaña se reconoce por su dirección: los rótulos son los mismos que en la general.
                await traceStep("filing-turiva-wait", () => page.waitForURL((url) => at("verVentas.do")(url) && url.searchParams.get("t") === "32", { waitUntil: "domcontentloaded" }));
                await verifySession(page);
                await loadBook(page, task.salesTurIva);
                const tApp = task.salesTurIva.records, tArca = await bookTotal(page);
                lines.push({ label: "Ventas por TurIVA", app: String(tApp), arca: String(tArca), ok: tApp === tArca });
                if (tApp !== tArca) return false;
            }
            if (label === "Comprobantes de compras" && task.proration) await loadProration(page, task.proration, lines);
        }
        await proceed(page, "filing-to-adjustments", /^\s*continuar a ajustes\s*$/i, "menuAjustes.jsp");
        return true;
    });
    // Con comprobantes de más o de menos la apertura no puede coincidir: no se sigue.
    if (!complete) return result();
    if (task.annexI || task.art91) await atStage("ADJUST", () => loadAdjustments(page, task));
    await atStage("OPENING", async () => {
        await proceed(page, "filing-opening-menu", /^\s*apertura de otros\s+conceptos\s*$/i, "menuInfoAdicional.jsp");
        await proceed(page, "filing-opening-credit", /^\s*editar\s*$/i, "verInfoAdicionalCreditoFiscal.do");
        await loadOpening(page, task.opening.credit);
        await proceed(page, "filing-opening-credit-restitution", /^\s*continuar a op\. rest\. cr[eé]d/i, "verInfoAdicionalRestCreditoFiscal.do");
        await loadOpening(page, task.opening.creditRestitution);
        await proceed(page, "filing-opening-debit", /^\s*continuar a op\..*d[eé]b/i, "verInfoAdicionalDebitoFiscal.do");
        await loadOpening(page, task.opening.debit);
        await proceed(page, "filing-opening-debit-restitution", /^\s*continuar a op\. rest\. d[eé]b/i, "verInfoAdicionalRestDebitoFiscal.do");
        await loadOpening(page, task.opening.debitRestitution);
        await proceed(page, "filing-opening-preview", /^\s*continuar a vista previa\s*$/i, "verVistaPrevia.do");
    });
    return atStage("PREVIEW", async () => {
        await verifyDraft(page, task);
        for (const [label, app] of [["Total del Débito Fiscal", task.expected.debit], ["Total del Crédito Fiscal", task.expected.credit]]) {
            const arca = await previewAmount(page, label);
            lines.push({ label, app, arca, ok: app === arca, money: true });
        }
        return result();
    });
}

export function loadFiling(task: ArcaFilingTask, options: ArcaDownloadOptions = {}): Promise<ArcaFilingResult> {
    return runInArca(task, options, 35_000, (context, portal, loginCuit) => load(context, portal, task, loginCuit, options.prepareContext ? 4000 : 120_000));
}

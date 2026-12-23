import { readFile } from "node:fs/promises";
import type { BrowserContext, Locator, Page } from "playwright-core";
import {
    atStage, dashedCuit, fail, markMutated, observe, openLedger, openPeriod, openService, runInArca, selectRepresentedClient, traceStep, verifySession,
    type ArcaDownloadOptions, type ArcaPortalTask,
} from "./browser";
import { determinationRows } from "./determination";
import type { FilingLine } from "./filing-plan";

/**
 * Carga del Libro IVA en el borrador del Portal IVA (PRE-01, etapa 1), hasta la
 * VISTA PREVIA. Pantallas relevadas el 21/12/2026: docs/presentacion-iva/README.md.
 *
 * «Finalizar registración y continuar» presenta el Libro IVA sin otra
 * confirmación: un bloqueo anula los clics sobre los botones que presentan. Sólo con
 * una tarea confirmada (`declaration`) presenta el Libro IVA y después la declaración
 * jurada (F.2051), cada uno si TODO coincide al centavo y con su único clic reservado
 * antes en el servidor. Nunca genera el VEP ni elimina comprobantes del borrador: si
 * sobra o falta alguno, se detiene e informa la diferencia.
 */
export interface FilingFile { name: string; content: string }
export interface FilingBook { cbte: FilingFile; aliquots: FilingFile | null; records: number }
export interface FilingAdjustment { contributions: string; computable: string }
/** Campos de «CF Computable Global», con punto decimal. «Global» lo calcula ARCA y se coteja. */
export interface FilingProration { direct: string; prorated: string; global: string; nonComputable: string; restitute: string }
export interface FilingTaxes { file: FilingFile | null; count: number; total: string }
/** Carga y determinación esperada del F.2051, con punto decimal. */
export interface FilingDeclaration {
    retentions: FilingTaxes; perceptions: FilingTaxes; customs: FilingTaxes; taxesTotal: string;
    previousFreeBalance: string; previousTechnicalBalance: string; technicalReduction: string; technicalBalanceArca: string; technicalBalanceInFavor: string;
    balanceToPay: string; freeBalanceInFavor: string;
}
export type FilingTarget = "BOOK" | "F2051";
/** Registro en el servidor del único clic que presenta cada parte; el servidor vuelve a verificar el cotejo. */
export interface SubmissionHooks { reserve: (target: FilingTarget, lines: FilingLine[]) => Promise<boolean>; submitted: (target: FilingTarget) => Promise<void>;
    /** Guarda un PDF que ARCA entrega después de presentar. */
    receipt?: (receipt: FilingReceipt) => Promise<void> }
export type ReceiptKind = FilingTarget | "FORM" | "BOOKFORM" | "BOOKVIEW";
export interface FilingReceipt { kind: ReceiptKind; content: string; transaction: string | null }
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
    /** Sólo en una corrida confirmada: presentar el Libro IVA y la declaración. */
    declaration?: FilingDeclaration | null;
    /** El Libro IVA ya está presentado: retoma la declaración que quedó en borrador. */
    resume?: boolean;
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

/** ARCA procesa el archivo a su ritmo: con miles de comprobantes tarda más de dos minutos (visto el 23/12/2026). */
const PROCESS_MS = 8 * 60_000;

/** Sólo vuelve a pedir la pantalla: si ARCA no responde, se repite sin riesgo (visto el 23/12/2026). */
async function reloadPage(page: Page, stage: "UPLOAD" | "OPENING", step: string) {
    const cdp = await page.context().newCDPSession(page);
    // Chrome no pide de nuevo mientras el pedido anterior sigue colgado: primero se cancela.
    await traceStep(step, () => observe(page, stage, (timeout) => page.reload({ waitUntil: "domcontentloaded", timeout }), 240_000, () => cdp.send("Page.stopLoading")));
    await cdp.detach();
    await verifySession(page);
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
            if (Date.now() >= until) {
                // Sólo el estado: la fila puede traer nombres y CUIT.
                console.warn(`[arca-filing] import pending file=${/importaci[oó]n de archivo/i.test(row)} state=${/en proceso|en espera|procesando|procesada|pendiente|encolad[ao]|enviad[ao]/i.exec(row)?.[0].toLowerCase() ?? "otro"}`);
                throw Object.assign(new Error("ARCA_WAIT_LIMIT"), { name: "TimeoutError" });
            }
            await page.waitForTimeout(1500);
            await history.getByRole("button", { name: /^actualizar$/i }).click();
        }
    }, PROCESS_MS));
    await reloadPage(page, "UPLOAD", "filing-import-reload");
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

/** False si ARCA rechaza el archivo: el motivo queda como renglón del cotejo, nunca en los registros. */
async function loadOpening(page: Page, file: FilingFile | null, lines: FilingLine[]): Promise<boolean> {
    if (!file) return true;
    await traceStep("filing-csv-open", () => control(page, /^\s*importar csv/i).click());
    const dialog = dialogOf(page, /^importar csv$/i);
    await traceStep("filing-csv-dialog", () => dialog.waitFor());
    await dialog.locator('input[type="file"]').setInputFiles(upload(file, "text/csv"));
    await traceStep("filing-csv-start", () => dialog.getByRole("button", { name: "Importar", exact: true }).click());
    const outcome = page.getByText(/datos importados correctamente/i).or(page.getByText(/\b(?:error|inv[aá]lid[oa]|rechazad[oa])\b/i)).filter({ visible: true }).first();
    await traceStep("filing-csv-result", () => outcome.waitFor());
    const shown = await outcome.innerText();
    if (!/datos importados correctamente/i.test(shown)) {
        console.warn("[arca-filing] csv rejected");
        // El motivo está en el cuerpo del aviso «Archivo inválido».
        const notice = page.locator('.modal,[role="dialog"]').filter({ hasText: shown }).filter({ visible: true }).last();
        const reason = (await notice.count() ? await notice.innerText() : shown).replace(/×|\baceptar\b/gi, " ").replace(/\s+/g, " ").trim().slice(0, 300);
        lines.push({ label: file.name, app: "Enviado", arca: reason, ok: false });
        return false;
    }
    await save(page, "filing-csv-save");
    return true;
}

/**
 * ARCA no admite la presentación si «Totales Ingresados» difiere de «Totales de Comprobantes», aunque el débito coincida.
 * Null si coinciden o si la pantalla no muestra los dos cuadros con los mismos renglones.
 */
async function openingDifference(page: Page): Promise<{ app: string; arca: string } | null> {
    const read = async () => {
        const [, own = "", books = ""] = /totales ingresados([\s\S]*?)totales de comprobantes([\s\S]*)/i.exec(await page.locator("body").innerText()) ?? [];
        const [a, b] = [own, books].map((text) => text.match(/-?\d{1,3}(?:\.\d{3})*,\d{2}(?!\d)/g) ?? []);
        const rows = a.length === b.length ? a.flatMap((value, i) => (value === b[i] ? [] : [[value, b[i]]])) : [];
        return rows.length ? { app: rows.map(([x]) => x).join(" · ").slice(0, 300), arca: rows.map(([, x]) => x).join(" · ").slice(0, 300) } : null;
    };
    if (!await read()) return null;
    // Los cuadros pueden haber quedado como antes de guardar.
    await reloadPage(page, "OPENING", "filing-opening-reload");
    await traceStep("filing-opening-reload-ready", () => control(page, /^\s*importar csv/i).waitFor());
    return read();
}

/** Importe de ARCA («1.162.791,06») con punto decimal; null si la fila no está. */
async function previewAmount(page: Page, label: string) {
    const row = page.locator("tr").filter({ has: page.getByText(label, { exact: true }) });
    if (await row.count() !== 1) fail("ARCA_PAGE", "filing-preview-row");
    const text = (await row.locator("td").last().innerText()).replace(/[$\s]/g, "");
    if (!/^-?\d{1,3}(\.\d{3})*,\d{2}$/.test(text)) fail("ARCA_PAGE", "filing-preview-amount");
    return text.replaceAll(".", "").replace(",", ".");
}

/** Presenta el Libro IVA: un solo clic, reservado antes en el servidor. Nunca se repite. */
async function submitBook(page: Page, hooks: SubmissionHooks, lines: FilingLine[]) {
    const button = control(page, /^\s*finalizar registraci[oó]n y continuar\s*$/i);
    await traceStep("filing-submit-button", () => button.waitFor());
    if (!await hooks.reserve("BOOK", lines)) fail("ARCA_FILING_CHANGED", "filing-submit-reserve");
    await page.evaluate(() => { (window as { arcaPresentar?: boolean }).arcaPresentar = true; });
    await traceStep("filing-submit-click", () => button.click({ noWaitAfter: true }));
    await traceStep("filing-submit-done", () => Promise.any([
        control(page, /^\s*registraci[oó]n realizada\s*$/i).waitFor(), page.waitForURL(inDeclaration, { waitUntil: "commit" }),
    ]).catch((error: AggregateError) => { throw error.errors[0]; }));
    await hooks.submitted("BOOK");
}

/** Botón de la declaración: en esa aplicación no todos son <button> (visto el 22/12/2026 en «Adjuntar» e «Importar»), así que vale el texto exacto. */
const labelled = (scope: Page | Locator, name: RegExp) =>
    scope.locator('a,button,[role="button"]').filter({ hasText: name }).or(scope.getByText(name)).filter({ visible: true }).first();

/** Adjunta en el campo de archivo; si ARCA no lo toma, con el selector que abre «Adjuntar» (no siempre es un botón). */
async function attach(page: Page, dialog: Locator, file: FilingFile) {
    const input = dialog.locator('input[type="file"]').first(), name = dialog.getByText(file.name).first();
    if (await input.count()) {
        await input.setInputFiles(upload(file, "text/csv"));
        if (await name.waitFor({ timeout: 10_000 }).then(() => true, () => false)) return;
    }
    const [chooser] = await traceStep("declaration-csv-attach", () => Promise.all([
        page.waitForEvent("filechooser", { timeout: 30_000 }), dialog.getByText(/^\s*adjuntar\s*$/i).first().click({ timeout: 30_000 }),
    ]));
    await chooser.setFiles(upload(file, "text/csv"));
    await traceStep("declaration-csv-name", () => name.waitFor());
}

const inDeclaration = (url: URL) => url.hostname.startsWith("siapweb-f2051.");
const hashOf = (hash: string) => (url: URL) => inDeclaration(url) && url.hash.split("?")[0] === `#/${hash}`;
const money = (text: string) => text.replaceAll(".", "").replace(",", ".");
const AMOUNT = "\\s*\\$?\\s*(-?\\d{1,3}(?:\\.\\d{3})*,\\d{2})";

/** Texto de la pantalla cuando deja de cambiar: la aplicación muestra ceros mientras consulta. */
async function settled(page: Page, step: string, ready: RegExp) {
    const until = Date.now() + 180_000, busy = Date.now() + 15_000;
    for (let last = ""; ;) {
        const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
        // «Procesando» tapa la pantalla mientras consulta; con límite, por si el texto queda en la página.
        if (ready.test(text) && text === last && (!/\bprocesando\b/i.test(text) || Date.now() > busy)) return text;
        if (Date.now() >= until) {
            // Sólo si apareció lo esperado, si seguía cambiando y si tapaba «Procesando»: nunca el texto.
            console.warn(`[arca-filing] settle timeout step=${step} ready=${ready.test(text)} changing=${text !== last} processing=${/\bprocesando\b/i.test(text)}`);
            throw Object.assign(new Error("ARCA_WAIT_LIMIT"), { name: "TimeoutError" });
        }
        last = text;
        await page.waitForTimeout(1500);
    }
}

async function goTo(page: Page, step: string, label: string | RegExp, hash: string) {
    const target = typeof label === "string" ? page.getByText(label, { exact: true }).filter({ visible: true }).first() : labelled(page, label);
    await traceStep(step, () => target.click());
    await traceStep(`${step}-wait`, () => page.waitForURL(hashOf(hash)));
}

const SECTIONS = [
    { key: "retentions", label: "Retenciones", hash: "retencion" }, { key: "perceptions", label: "Percepciones impositivas", hash: "impositivas" },
    { key: "customs", label: "Percepciones aduaneras", hash: "aduaneras" },
] as const;

/** Total neto de la sección; espera a que ARCA termine una importación en curso, saliendo y volviendo a entrar. */
async function sectionTotal(page: Page, index: number) {
    const until = Date.now() + 180_000;
    for (;;) {
        // Vacía, ARCA dice «No tenés retenciones registradas» pero «No tenés percepciones cargadas» (visto el 23/12/2026).
        const text = await settled(page, "declaration-section-total", /no ten[eé]s (?:retenciones|percepciones)|total neto de (?:retenciones|percepciones)|puede demorar unos minutos/i);
        if (!/puede demorar unos minutos/i.test(text)) {
            const found = new RegExp(`total neto de (?:retenciones|percepciones)${AMOUNT}`, "i").exec(text);
            if (!found && !/no ten[eé]s/i.test(text)) fail("ARCA_PAGE", "declaration-section-total");
            return found ? money(found[1]) : "0.00";
        }
        if (Date.now() >= until) throw Object.assign(new Error("ARCA_WAIT_LIMIT"), { name: "TimeoutError" });
        await page.waitForTimeout(3000);
        await reenterSection(page, index);
    }
}

/** Sale a otra sección y vuelve: es lo que hace que ARCA muestre lo recién importado. */
async function reenterSection(page: Page, index: number) {
    const other = SECTIONS[index === 0 ? 1 : 0];
    await goTo(page, "declaration-section-leave", other.label, other.hash);
    await openSection(page, index);
}

async function openSection(page: Page, index: number) {
    const { label, hash } = SECTIONS[index];
    // El nombre exacto de la dirección de aduaneras no se relevó: se reconoce por el título.
    await traceStep("declaration-section", () => page.getByText(label, { exact: true }).filter({ visible: true }).first().click());
    if (hash === "aduaneras") await traceStep("declaration-section-wait", () => page.getByRole("heading", { name: new RegExp(`^${label}`, "i") }).first().waitFor());
    else await traceStep("declaration-section-wait", () => page.waitForURL(hashOf(hash)));
}

/**
 * Declaración jurada (F.2051): retenciones y percepciones, saldo de libre disponibilidad y lectura de la
 * determinación. Si ARCA ya muestra el total de la app no toca nada; si no, importa el CSV del paquete.
 */
async function loadDeclaration(page: Page, task: ArcaFilingTask, d: FilingDeclaration, lines: FilingLine[]) {
    await traceStep("declaration-open", () => page.waitForURL(hashOf("datosIniciales")));
    const header = await settled(page, "declaration-header", /declaraci[oó]n jurada de iva/i);
    if (!header.includes(task.cuit) && !header.includes(dashedCuit(task.cuit))) fail("REPRESENTATION_REQUIRED", "declaration-taxpayer");
    if (!header.includes(`${String(task.month).padStart(2, "0")}/${task.year}`)) fail("ARCA_PERIOD", "declaration-period");
    if (!/original\s*-\s*borrador/i.test(header)) fail("ARCA_FILING_NOT_ORIGINAL", "declaration-original-draft");
    await goTo(page, "declaration-continue", /^\s*continuar\s*$/i, "declaracion.container");
    const add = (label: string, app: string, arca: string) => { lines.push({ label, app, arca, ok: app === arca, money: true }); return app === arca; };

    await goTo(page, "declaration-taxes", "Retenciones y percepciones", "retencion");
    for (const [index, { key, label }] of SECTIONS.entries()) {
        // Aduaneras no se relevó con datos: sólo se abre si la app tiene. Si ARCA tuviera otras, difiere el total de la determinación.
        if (key === "customs" && !d.customs.file) continue;
        if (index) await openSection(page, index);
        let total = await sectionTotal(page, index);
        const { file, total: expected } = d[key];
        if (total !== expected && file) {
            await traceStep("declaration-csv-open", () => labelled(page, /^\s*importar csv\s*$/i).click());
            const dialog = page.getByRole("dialog").filter({ hasText: /importaci[oó]n de archivo/i }).filter({ visible: true });
            await traceStep("declaration-csv-dialog", () => dialog.waitFor());
            await attach(page, dialog, file);
            await traceStep("declaration-csv-start", () => labelled(dialog, /^\s*importar\s*$/i).click());
            await traceStep("declaration-csv-closed", () => dialog.waitFor({ state: "hidden" }));
            // Un total distinto puede ser el anterior: se vuelve a entrar antes de darlo por diferencia.
            for (let attempt = 0; attempt < 4; attempt++) {
                if (attempt) await page.waitForTimeout(2000);
                await reenterSection(page, index);
                total = await sectionTotal(page, index);
                if (total === expected) break;
            }
        }
        add(label, expected, total);
    }
    await goTo(page, "declaration-taxes-back", /^\s*volver\s*$/i, "declaracion.container");

    await goTo(page, "declaration-balance", "Administración de saldos", "saldoLibrePerAnt");
    await settled(page, "declaration-balance", /saldo a favor del per[ií]odo anterior/i);
    const input = page.locator("input:visible").first();
    const changed = money(await input.inputValue()) !== d.previousFreeBalance;
    if (changed) {
        await input.fill(d.previousFreeBalance.replace(".", ","));
        await input.blur();
    }
    const balance = await settled(page, "declaration-balance-typed", /saldo a favor del per[ií]odo anterior/i);
    if (money(await input.inputValue()) !== d.previousFreeBalance) fail("ARCA_PAGE", "declaration-balance-value");
    // ARCA no admite más que lo informado en la declaración anterior.
    const limit = new RegExp(`supera los${AMOUNT}`, "i").exec(balance);
    if (limit) add("Libre disponibilidad admitida por ARCA", d.previousFreeBalance, money(limit[1]));
    if (changed && !limit) {
        await traceStep("declaration-balance-save", () => labelled(page, /^\s*aceptar\s*$/i).click());
        await page.waitForURL(hashOf("declaracion.container"), { timeout: 10_000 }).catch(() => undefined);
    }
    // Sin cambios, «Aceptar» no hace nada: se sale con «Cancelar». Si algo no quedó guardado, difiere la determinación.
    if (!hashOf("declaracion.container")(new URL(page.url()))) await goTo(page, "declaration-balance-leave", /^\s*cancelar\s*$/i, "declaracion.container");

    await goTo(page, "declaration-result", "Determinación del impuesto", "determinacionImpuesto");
    for (const [label, app, arca] of await determination(page, task, d)) add(label, app, arca);
}

/** Lee la determinación (o su vista previa). ARCA sólo muestra los renglones que corresponden: el que falta vale cero. */
async function determination(page: Page, task: ArcaFilingTask, d: FilingDeclaration): Promise<Array<[label: string, app: string, arca: string]>> {
    let rest = await settled(page, "declaration-determination", /total del d[eé]bito fiscal del per[ií]odo\s*\$/i);
    const rows = determinationRows(task.expected, d).map(([label, pattern, app]): [string, string, string] => {
        const found = new RegExp(`${pattern}${AMOUNT}`, "i").exec(rest);
        rest = rest.replace(new RegExp(`${pattern}${AMOUNT}`, "gi"), " ");
        return [label, app, found ? money(found[1]) : "0.00"];
    });
    // Pagos a cuenta u otro renglón que la app no calcula: con importe, no coincide.
    const other = [...rest.matchAll(/\$\s*(-?\d{1,3}(?:\.\d{3})*,\d{2})/g)].map((m) => money(m[1])).find((v) => Number(v));
    return other ? [...rows, ["Otro importe que ARCA suma y la app no", "0.00", other]] : rows;
}

/** Portal IVA → período → tarjeta «Declaración · Estado BORRADOR» → CONTINUAR. Al lado está ELIMINAR: el bloqueo lo anula. */
async function openDeclaration(page: Page, task: ArcaFilingTask, timeout: number) {
    const period = `${String(task.month).padStart(2, "0")}/${task.year}`;
    await openPeriod(page, period);
    await traceStep("declaration-draft-card", () => page.getByText(/estado\s+borrador/i).filter({ visible: true }).first().waitFor());
    const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    if (!text.includes(task.cuit) && !text.includes(dashedCuit(task.cuit))) fail("REPRESENTATION_REQUIRED", "declaration-draft-taxpayer");
    if (!new RegExp(`per[ií]odo fiscal\\s*:\\s*${period}`, "i").test(text)) fail("ARCA_PERIOD", "declaration-draft-period");
    if (/rectificativ/i.test(text)) fail("ARCA_FILING_NOT_ORIGINAL", "declaration-draft-amended");
    // ARCA puede seguir en la misma pestaña o abrir otra.
    const popup = page.context().waitForEvent("page", { timeout });
    popup.catch(() => undefined);
    await traceStep("declaration-draft-continue", () => control(page, /^\s*continuar\s*$/i).click({ noWaitAfter: true }));
    const next = await traceStep("declaration-draft-open", () => Promise.any([page.waitForURL(inDeclaration, { waitUntil: "commit" }).then(() => page), popup])
        .catch((error: AggregateError) => { throw error.errors[0]; }));
    next.setDefaultTimeout(timeout);
    return next;
}

/** Presenta la declaración jurada: vuelve a leer la vista previa y hace un solo intento, reservado antes en el servidor. */
async function submitDeclaration(page: Page, task: ArcaFilingTask, d: FilingDeclaration, hooks: SubmissionHooks, lines: FilingLine[]) {
    await goTo(page, "declaration-result-back", /^\s*volver\s*$/i, "declaracion.container");
    await goTo(page, "declaration-preview", /^\s*continuar\s*$/i, "vistaPrevia");
    if ((await determination(page, task, d)).some(([, app, arca]) => app !== arca)) fail("ARCA_FILING_CHANGED", "declaration-preview-amounts");
    const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    if (!text.includes(task.cuit) && !text.includes(dashedCuit(task.cuit))) fail("REPRESENTATION_REQUIRED", "declaration-preview-taxpayer");
    if (!text.includes(`${String(task.month).padStart(2, "0")}/${task.year}`)) fail("ARCA_PERIOD", "declaration-preview-period");
    if (!/original\s*-\s*borrador/i.test(text)) fail("ARCA_FILING_NOT_ORIGINAL", "declaration-preview-draft");
    const button = labelled(page, /^\s*presentar\s*$/i);
    await traceStep("declaration-submit-button", () => button.waitFor());
    if (!await hooks.reserve("F2051", lines)) fail("ARCA_FILING_CHANGED", "declaration-submit-reserve");
    await page.evaluate(() => { (window as { arcaPresentar?: boolean }).arcaPresentar = true; });
    await traceStep("declaration-submit-click", () => button.click({ noWaitAfter: true }));
    const dialog = page.getByRole("dialog").filter({ hasText: /presentar declaraci[oó]n jurada/i }).filter({ visible: true });
    await traceStep("declaration-submit-dialog", () => dialog.waitFor());
    await traceStep("declaration-submit-accept", () => labelled(dialog, /^\s*aceptar\s*$/i).click({ noWaitAfter: true }));
    await traceStep("declaration-submit-done", () => page.getByText(/declaraci[oó]n jurada se present[oó] con [eé]xito/i).first().waitFor());
    await hooks.submitted("F2051");
}

const evidence = async (page: Page, lines: FilingLine[]): Promise<ArcaFilingResult> => ({
    lines, screenshot: (await page.screenshot({ fullPage: true, type: "jpeg", quality: 60 })).toString("base64"),
});

const TRANSACTION = /nro\. de transacci[oó]n\s*:?\s*(\d{4,20})/i;
const RECEIPTS_MS = 180_000;

/** PDF de una pantalla de ARCA, sólo si es del contribuyente y del período presentados. */
async function printed(page: Page, task: ArcaPortalTask, kind: ReceiptKind, period: string): Promise<FilingReceipt> {
    const text = await settled(page, "receipt-transaction", TRANSACTION);
    if (!text.includes(task.cuit) && !text.includes(dashedCuit(task.cuit))) fail("REPRESENTATION_REQUIRED", "receipt-taxpayer");
    if (!text.includes(period)) fail("ARCA_PERIOD", "receipt-period");
    return { kind, content: (await page.pdf({ format: "A4", printBackground: true })).toString("base64"), transaction: TRANSACTION.exec(text)![1] };
}

/** Declaraciones juradas presentadas → Libro IVA (0) o Declaración Jurada de IVA (1): los íconos de la original del período. */
async function filedIcons(page: Page, task: ArcaPortalTask, card: 0 | 1, limit: number) {
    const period = `${String(task.month).padStart(2, "0")}/${task.year}`, icon = 'a,button,[role="button"]';
    const consult = page.locator(icon).filter({ hasText: /^\s*consultar\s*$/i }).filter({ visible: true });
    // «Iniciando autenticación» termina en el inicio aunque ya se haya pedido la lista: se espera el encabezado y, si no aparece, se vuelve a pedir desde el inicio.
    for (let left = 3; left > 0; left--) {
        const wait = { timeout: limit / 3 };
        await page.getByText(new RegExp(`${task.cuit}|${dashedCuit(task.cuit)}`)).filter({ visible: true }).first().waitFor(wait).catch(() => undefined);
        await traceStep("receipt-list-open", () => page.goto("https://siapweb.cloud.afip.gob.ar/iva/#/anteriores", { waitUntil: "domcontentloaded" }));
        const cards = consult.nth(1).waitFor(wait);
        if (left === 1) await traceStep("receipt-list-cards", () => cards);
        else if (await cards.then(() => true, () => false)) break;
        else {
            console.warn(`[arca-filing] receipt list retry screen=${new URL(page.url()).hash.split("?")[0]} buttons=${await consult.count()}`);
            await page.goto("https://siapweb.cloud.afip.gob.ar/iva/#/init", { waitUntil: "domcontentloaded" });
        }
    }
    await consult.nth(card).click();
    await traceStep("receipt-list-wait", () => page.waitForURL((url) => url.hash.startsWith(card ? "#/declaraciones.anteriores" : "#/livas.anteriores")));
    // El período como texto completo de su celda: la fecha de presentación (22/12/2026) también contiene «12/2026».
    const row = page.locator('tr,[role="row"],li,div').filter({ has: page.getByText(period, { exact: true }) }).filter({ hasText: /original/i })
        .filter({ has: page.locator(icon) }).filter({ visible: true }).last();
    await traceStep("receipt-list-row", () => row.waitFor());
    const list = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    if (!list.includes(task.cuit) && !list.includes(dashedCuit(task.cuit))) fail("REPRESENTATION_REQUIRED", "receipt-list-taxpayer");
    // Libro: acuse, ver. Declaración: acuse, ver, formulario, VEP. Con otra cantidad no se adivina cuál es cuál.
    const icons = row.locator(icon).filter({ hasNotText: /rectificar/i });
    if (await icons.count() !== (card ? 4 : 2)) fail("ARCA_PAGE", "receipt-list-icons");
    return icons;
}

/** Comprobantes del Libro IVA: la original del período → ver → «Acuse», «Presentación» (F.2083) y la propia vista previa. */
async function bookReceipts(page: Page, task: ArcaPortalTask, limit: number): Promise<Array<() => Promise<FilingReceipt>>> {
    const period = `${String(task.month).padStart(2, "0")}/${task.year}`, icons = await filedIcons(page, task, 0, limit);
    await traceStep("receipt-book-view", () => icons.nth(1).click({ noWaitAfter: true }));
    await traceStep("receipt-book-preview", () => page.waitForURL(at("verVistaPrevia.do"), { waitUntil: "domcontentloaded" }));
    await verifySession(page);
    if (!(await page.locator("body").innerText()).includes(period)) fail("ARCA_PERIOD", "receipt-book-period");
    let transaction: string | null = null;
    const download = async (kind: ReceiptKind, button: RegExp, prefix: string): Promise<FilingReceipt> => {
        const [file] = await traceStep("receipt-book-download", () => Promise.all([page.waitForEvent("download"), control(page, button).click()]));
        // acuse_presentacion_libro_iva_<cuit>_<n>_<transacción>.pdf | formulario_2083_300_<cuit>_<n>_<transacción>.pdf
        const suggested = file.suggestedFilename(), name = /_(\d{11})_\d+_(\d{4,20})\.pdf$/i.exec(suggested);
        if (name?.[1] !== task.cuit || !suggested.startsWith(prefix)) fail("REPRESENTATION_REQUIRED", "receipt-book-name");
        transaction = name[2];
        return { kind, content: (await readFile(await file.path())).toString("base64"), transaction };
    };
    return [
        () => download("BOOK", /^\s*acuse\s*$/i, "acuse_"),
        () => download("BOOKFORM", /^\s*presentaci[oó]n\s*$/i, "formulario_2083_"),
        async () => ({ kind: "BOOKVIEW", content: (await page.pdf({ format: "A4", printBackground: true })).toString("base64"), transaction }),
    ];
}

/** Después de presentar: guarda lo que ARCA entrega. Que falle no cambia nada de lo presentado. `listed`: desde «presentadas», con los tipos ya guardados. */
async function saveReceipts(page: Page, task: ArcaPortalTask, save: NonNullable<SubmissionHooks["receipt"]>, reopen: () => Promise<Page>, timeout: number, listed?: ReceiptKind[]) {
    const limit = Math.min(timeout, 45_000);
    page.setDefaultTimeout(limit);
    const month = String(task.month).padStart(2, "0");
    type Step = () => Promise<FilingReceipt | Step[]>;
    const has = (kind: ReceiptKind) => listed?.includes(kind) ?? false;
    const all: Array<[boolean, Step]> = [
        [has("F2051"), async () => {
            const open = listed ? (await filedIcons(page, task, 1, limit)).nth(0) : labelled(page, /^\s*descargar acuse\s*$/i);
            const [ticket] = await traceStep("receipt-declaration-open", () => Promise.all([page.waitForEvent("popup"), open.click()]));
            try { return await printed(ticket, task, "F2051", `${task.year}-${month}`); } finally { await ticket.close(); }
        }],
        [has("FORM"), async () => {
            if (listed) {
                const icons = await filedIcons(page, task, 1, limit);
                await traceStep("receipt-form-open", () => icons.nth(2).click({ noWaitAfter: true }));
                await traceStep("receipt-form-wait", () => page.waitForURL(hashOf("report.comprobante")));
            } else await goTo(page, "receipt-form", /^\s*descargar formulario\s*$/i, "report.comprobante");
            return printed(page, task, "FORM", `${task.year}${month}`);
        }],
        [has("BOOK") && has("BOOKFORM") && has("BOOKVIEW"), async () => {
            // El formulario sale de Portal IVA: se abre otra vez el servicio. Si ya estaba guardado, la página sigue ahí.
            const fresh = has("FORM") ? page : await traceStep("receipt-portal-reopen", reopen);
            fresh.setDefaultTimeout(limit);
            return bookReceipts(fresh, task, limit);
        }],
    ];
    const steps = all.filter(([done]) => !done).map(([, step]) => step);
    let timer: ReturnType<typeof setTimeout> | undefined, over = false;
    const work = async () => {
        for (let step = steps.shift(); step; step = steps.shift()) {
            if (over) return;
            try {
                const got = await step();
                if (Array.isArray(got)) steps.unshift(...got); else await save(got);
            } catch (error) { console.warn(`[arca-filing] receipt skipped error=${error instanceof Error ? error.name : "unknown"}`); }
        }
    };
    await Promise.race([work(), new Promise<void>((resolve) => { timer = setTimeout(() => { over = true; resolve(); }, RECEIPTS_MS); })]);
    clearTimeout(timer);
}

/** Carga, coteja y presenta la declaración. Una sola diferencia, aunque sea de un centavo, la deja en borrador. */
async function fileDeclaration(page: Page, task: ArcaFilingTask, declaration: FilingDeclaration, hooks: SubmissionHooks, lines: FilingLine[], reopen: () => Promise<Page>, timeout: number) {
    const stalled = await atStage("DECLARATION", async () => {
        try {
            await loadDeclaration(page, task, declaration, lines);
            return null;
        } catch (error) {
            // Todavía no se presentó: en vez de un código, muestra en qué pantalla quedó ARCA, con la captura.
            if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
            const at = new URL(page.url()).hash.split("?")[0].slice(0, 60) || "sin abrir la declaración";
            lines.push({ label: "Pantalla de la declaración en ARCA", app: "Completa", arca: `No terminó de responder (${at})`, ok: false });
            return evidence(page, lines);
        }
    });
    if (stalled) return stalled;
    if (lines.some((line) => !line.ok)) return evidence(page, lines);
    await atStage("DECLARE", () => submitDeclaration(page, task, declaration, hooks, lines));
    const result = await evidence(page, lines);
    if (hooks.receipt) await atStage("RECEIPTS", () => saveReceipts(page, task, hooks.receipt!, reopen, timeout));
    return result;
}

async function enterPortal(context: BrowserContext, portal: Page, task: ArcaPortalTask, loginCuit: string) {
    const page = await openService(context, portal, "Portal IVA");
    // Con la sesión ya iniciada, el representado se ve recién cuando termina «Iniciando autenticación».
    await page.getByText(/\[\s*CUIT/i).filter({ visible: true }).first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    await selectRepresentedClient(page, task, loginCuit);
    return page;
}

async function openPortal(context: BrowserContext, portal: Page, task: ArcaPortalTask, loginCuit: string, ledgerTimeout: number) {
    // Última barrera: ningún clic llega a un botón que presente (salvo el reservado) ni a «Generar VEP».
    await context.addInitScript(() => /^(liva|siapweb-f2051|siapweb\.cloud)/.test(location.hostname) && document.addEventListener("click", (event) => {
        const clicked = event.target as Element | null, target = clicked?.closest?.("a,button,input,[role=button]")
            // Un botón armado con otra etiqueta: su propio texto, si es corto (no el de un contenedor).
            ?? ((clicked?.textContent ?? "").trim().length <= 40 ? clicked : null);
        const text = `${target?.textContent ?? ""} ${(target as HTMLInputElement | null)?.value ?? ""}`;
        const once = window as { arcaPresentar?: boolean };
        if (once.arcaPresentar && (location.hostname.startsWith("liva") ? /finalizar registraci/i : /^\s*presentar\s*$/i).test(text)) { once.arcaPresentar = false; return; }
        if (/finalizar registraci|\bpresentar\b|generar vep/i.test(text) || (location.hostname.startsWith("siapweb.cloud") && (/^\s*(eliminar|rectificar)\s*$/i.test(text) || /-(usd|dollar|money)\b|\bvep\b/i.test(target?.outerHTML ?? "")))) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true));
    const page = await atStage("SERVICE", () => openService(context, portal, "Portal IVA"));
    await atStage("REPRESENTATION", () => selectRepresentedClient(page, task, loginCuit));
    page.setDefaultTimeout(ledgerTimeout);
    return page;
}

/** Baja los comprobantes de lo que la app ya presentó. No carga ni presenta nada. */
export async function downloadReceipts(task: ArcaPortalTask, options: ArcaDownloadOptions, save: NonNullable<SubmissionHooks["receipt"]>, saved: ReceiptKind[] = []) {
    const timeout = options.prepareContext ? 4000 : 90_000;
    await runInArca(task, options, 45_000, async (context, portal, loginCuit) => {
        const page = await openPortal(context, portal, task, loginCuit, timeout);
        await atStage("RECEIPTS", () => saveReceipts(page, task, save, () => enterPortal(context, portal, task, loginCuit), timeout, saved));
    });
}

async function load(context: BrowserContext, portal: Page, task: ArcaFilingTask, loginCuit: string, ledgerTimeout: number, hooks?: SubmissionHooks): Promise<ArcaFilingResult> {
    let page = await openPortal(context, portal, task, loginCuit, ledgerTimeout);
    const reopen = () => enterPortal(context, portal, task, loginCuit);
    if (task.resume) {
        if (!task.declaration || !hooks) fail("ARCA_PAGE", "declaration-resume-task");
        const declaration = task.declaration, resumed: FilingLine[] = [];
        page = await atStage("LEDGER", () => openDeclaration(page, task, ledgerTimeout));
        return fileDeclaration(page, task, declaration, hooks, resumed, reopen, ledgerTimeout);
    }
    // Nunca descarta el borrador de otro período para hacer lugar a la carga.
    await atStage("LEDGER", () => openLedger(page, { ...task, keepDrafts: "ALL", originalOnly: true }));

    const lines: FilingLine[] = [];
    const result = () => evidence(page, lines);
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
    const opened = await atStage("OPENING", async () => {
        await proceed(page, "filing-opening-menu", /^\s*apertura de otros\s+conceptos\s*$/i, "menuInfoAdicional.jsp");
        await proceed(page, "filing-opening-credit", /^\s*editar\s*$/i, "verInfoAdicionalCreditoFiscal.do");
        if (!await loadOpening(page, task.opening.credit, lines)) return false;
        await proceed(page, "filing-opening-credit-restitution", /^\s*continuar a op\. rest\. cr[eé]d/i, "verInfoAdicionalRestCreditoFiscal.do");
        if (!await loadOpening(page, task.opening.creditRestitution, lines)) return false;
        await proceed(page, "filing-opening-debit", /^\s*continuar a op\..*d[eé]b/i, "verInfoAdicionalDebitoFiscal.do");
        if (!await loadOpening(page, task.opening.debit, lines)) return false;
        const difference = await openingDifference(page);
        if (difference) lines.push({ label: "Apertura del Débito Fiscal (ingresado / comprobantes)", ...difference, ok: false });
        await proceed(page, "filing-opening-debit-restitution", /^\s*continuar a op\. rest\. d[eé]b/i, "verInfoAdicionalRestDebitoFiscal.do");
        if (!await loadOpening(page, task.opening.debitRestitution, lines)) return false;
        await proceed(page, "filing-opening-preview", /^\s*continuar a vista previa\s*$/i, "verVistaPrevia.do");
        return true;
    });
    if (!opened) return result();
    const preview = await atStage("PREVIEW", async () => {
        await verifyDraft(page, task);
        for (const [label, app] of [["Total del Débito Fiscal", task.expected.debit], ["Total del Crédito Fiscal", task.expected.credit]]) {
            const arca = await previewAmount(page, label);
            lines.push({ label, app, arca, ok: app === arca, money: true });
        }
        return result();
    });
    if (!task.declaration || !hooks || lines.some((line) => !line.ok)) return preview;
    const declaration = task.declaration;
    await atStage("SUBMIT", () => submitBook(page, hooks, lines));
    return fileDeclaration(page, task, declaration, hooks, lines, reopen, ledgerTimeout);
}

export function loadFiling(task: ArcaFilingTask, options: ArcaDownloadOptions = {}, hooks?: SubmissionHooks): Promise<ArcaFilingResult> {
    return runInArca(task, options, 35_000, (context, portal, loginCuit) => load(context, portal, task, loginCuit, options.prepareContext ? 4000 : 120_000, hooks));
}

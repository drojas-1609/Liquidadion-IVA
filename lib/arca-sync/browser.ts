import { portalBookBytes } from "../libro-iva-import/portal-book";
import { AsyncLocalStorage } from "node:async_hooks";
import { waitReadOnly } from "./progress";
import { chromium, type Browser, type BrowserContext, type Page, type Download } from "playwright-core";
import lambdaChromium from "@sparticuz/chromium";
import { readFile } from "node:fs/promises";
import { credentialKey, openCredential } from "./credential-crypto";
import { syncCredentials } from "./auth";
import { scheduleDate } from "./calendar";
import { CREDIT_COMPUTATION_LABELS, NO_OPERATIONS_LABEL, OPERATION_FIELDS, OPERATION_LABELS, usesPortalIva, type ArcaInitialData } from "./initial-data";

export type ArcaTimeoutStage = "LOGIN" | "SERVICE" | "REPRESENTATION" | "QUERY" | "LEDGER" | "BOOK" | "IMPORT" | "EXPORT"
    | "UPLOAD" | "ADJUST" | "OPENING" | "PREVIEW" | "SUBMIT" | "DECLARATION" | "DECLARE" | "RECEIPTS";

/**
 * Códigos que distinguen dónde falló la descarga:
 *  - ARCA_SESSION / VERIFICATION_REQUIRED: sesión vencida o verificación pendiente;
 *  - REPRESENTATION_REQUIRED: ARCA no confirmó el CUIT del cliente;
 *  - ARCA_PERIOD: ARCA no confirmó el período pedido;
 *  - ARCA_PAGE: la pantalla no tiene los controles esperados (no hay archivo);
 *  - ARCA_DOWNLOAD: la exportación no entregó contenido;
 *  - ARCA_FORMAT: el archivo descargado es inutilizable (vacío o excedido);
 *  - ARCA_DRAFT_OTHER_PERIOD: IVA Simple tiene abierto el borrador de un período
 *    distinto y no se pudo verificar el descarte;
 *  - ARCA_INITIAL_DATA_REQUIRED: IVA Simple pide los datos iniciales del período
 *    y no hay una elección guardada para el cliente o el período;
 *  - ARCA_TURIVA_TAB: el período indica TurIVA y el libro no muestra esa pestaña;
 *  - ARCA_FILING_NOT_ORIGINAL: el período no tiene un borrador original (ya se
 *    presentó o es rectificativa): la carga no toca nada;
 *  - ARCA_FILING_REJECTED: ARCA rechazó un archivo de la carga;
 *  - ARCA_FILING_CHANGED: el servidor no reservó el clic de la presentación: no se presentó nada.
 * Si el importador rechaza el contenido, la tarea queda con IMPORT_REJECTED.
 * «Sin resultados» no es un error: la tarea termina EMPTY.
 */
export type ArcaErrorCode = "ARCA_SESSION" | "ARCA_DOWNLOAD" | "ARCA_FORMAT" | "ARCA_PAGE" | "ARCA_PERIOD" | "CREDENTIALS_MISSING"
    | "VERIFICATION_REQUIRED" | "REPRESENTATION_REQUIRED" | "ARCA_DRAFT_OTHER_PERIOD" | "ARCA_INITIAL_DATA_REQUIRED" | "ARCA_TURIVA_TAB"
    | "ARCA_FILING_NOT_ORIGINAL" | "ARCA_FILING_REJECTED" | "ARCA_FILING_CHANGED" | `ARCA_TIMEOUT_${ArcaTimeoutStage}`;

export class ArcaBrowserError extends Error {
    constructor(readonly code: ArcaErrorCode) {
        super(code);
        this.name = "ArcaBrowserError";
    }
}

const execution = new AsyncLocalStorage<{ options: ArcaDownloadOptions; mutated: boolean }>();

export async function report(stage: ArcaTimeoutStage, retry = 0) {
    try { await execution.getStore()?.options.onProgress?.(stage, retry); }
    catch { /* La descarga puede continuar sin telemetría. */ }
}

export function observe(page: Page, stage: ArcaTimeoutStage, wait: (timeout: number) => Promise<unknown>, budget = stage === "LEDGER" ? 240000 : 120000,
    check: () => Promise<unknown> = () => verifySession(page)) {
    const options = execution.getStore()?.options;
    return waitReadOnly(wait, options?.prepareContext ? 4000 : budget,
        options?.deadline ?? Infinity, async retry => {
            await check();
            await report(stage, retry);
        });
}

export async function atStage<T>(stage: ArcaTimeoutStage, operation: () => Promise<T>): Promise<T> {
    if (stage !== "QUERY") await report(stage);
    try {
        return await operation();
    } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError") {
            throw new ArcaBrowserError(`ARCA_TIMEOUT_${stage}`);
        }
        throw error;
    }
}

// Los registros sólo llevan nombres de pasos y códigos fijos del conector:
// nunca claves, cookies, direcciones con parámetros ni datos de comprobantes.
export async function traceStep<T>(step: string, operation: () => Promise<T>): Promise<T> {
    try {
        return await operation();
    } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError") {
            console.warn(`[arca-sync] timeout step=${step}`);
        }
        throw error;
    }
}

export function fail(code: ArcaErrorCode, step: string): never {
    console.warn(`[arca-sync] fail step=${step} code=${code}`);
    throw new ArcaBrowserError(code);
}

export const dashedCuit = (cuit: string) => `${cuit.slice(0, 2)}-${cuit.slice(2, 10)}-${cuit.slice(10)}`;
const periodDates = (task: { year: number; month: number }) => {
    const month = String(task.month).padStart(2, "0");
    const last = new Date(Date.UTC(task.year, task.month, 0)).getUTCDate();
    return { start: `01/${month}/${task.year}`, end: `${last}/${month}/${task.year}` };
};

const MAX_EXPORT_BYTES = 2 * 1024 * 1024;

/** Datos para entrar a ARCA por un cliente y un período. */
export interface ArcaPortalTask {
    cuit: string;
    clientId?: string;
    organizationId?: string;
    storedCredential?: { targetCuit: string; envelope: string } | null;
    year: number;
    month: number;
    /** Condición fiscal del cliente: Monotributo consulta Mis Comprobantes; el resto, el Portal IVA. */
    condition?: string;
    /** Datos iniciales de IVA Simple elegidos para el período (o los del cliente). */
    initialData?: ArcaInitialData | null;
    /** Borradores de otros períodos («MM/AAAA») que no se descartan porque la app los cargó; «ALL»: ninguno. */
    keepDrafts?: string[] | "ALL";
    /** La carga no abre una rectificativa: sólo trabaja sobre la declaración original. */
    originalOnly?: boolean;
}

export interface ArcaDownloadTask extends ArcaPortalTask {
    source: "SALES" | "PURCHASES" | "RETENTIONS" | "PERCEPTIONS";
}

type Credential = { cuit: string; password: string };
type ArcaFile = { file: string; format?: "PORTAL_CSV" | "MIS_COMPROBANTES" };
export type ArcaDownloadResult = { files: ArcaFile[]; empty: boolean };

function credentialFor(task: ArcaPortalTask): Credential {
    if (task.storedCredential) {
        const key = credentialKey();
        if (key && task.clientId && task.organizationId && task.storedCredential.targetCuit === task.cuit) {
            try {
                return openCredential(task.storedCredential.envelope, {
                    clientId: task.clientId, organizationId: task.organizationId, targetCuit: task.cuit,
                }, key);
            } catch {
                throw new ArcaBrowserError("CREDENTIALS_MISSING");
            }
        }
        throw new ArcaBrowserError("CREDENTIALS_MISSING");
    }
    const credential = syncCredentials(task.cuit, task.clientId);
    if (!credential) throw new ArcaBrowserError("CREDENTIALS_MISSING");
    return credential;
}

export async function verifySession(page: Page) {
    const text = await page.locator("body").innerText({ timeout: 15000 });
    if (/no se encuentra logueado|su sesión expiró|sesión.*vencida|expiredSession/i.test(text + page.url())) {
        throw new ArcaBrowserError("ARCA_SESSION");
    }
    if (/captcha|verificá que sos|verifica que eres/i.test(text)) throw new ArcaBrowserError("VERIFICATION_REQUIRED");
}

function serviceSearch(page: Page) {
    const label = /buscá trámites y servicios/i;
    return page.getByPlaceholder(label)
        .or(page.getByRole("searchbox", { name: label }))
        .or(page.getByRole("textbox", { name: label }));
}

async function login(context: BrowserContext, credential: Credential) {
    const page = await context.newPage();
    await page.goto("https://auth.afip.gob.ar/contribuyente_/login.xhtml", { waitUntil: "domcontentloaded" });
    await page.getByRole("spinbutton").fill(credential.cuit);
    await page.getByRole("button", { name: "Siguiente", exact: true }).click();
    if (new URL(page.url()).origin !== "https://auth.afip.gob.ar") throw new ArcaBrowserError("ARCA_SESSION");
    await page.locator('input[type="password"]').fill(credential.password);
    await page.getByRole("button", { name: "Ingresar", exact: true }).click();
    await page.waitForURL("https://portalcf.cloud.afip.gob.ar/portal/app/**", { timeout: 30000 });
    await serviceSearch(page).first().waitFor({ timeout: 20000 });
    await verifySession(page);
    const heading = await page.locator("body").innerText();
    if (!heading.replace(/\D/g, "").includes(credential.cuit)) throw new ArcaBrowserError("ARCA_SESSION");
    return page;
}

export async function openService(context: BrowserContext, portal: Page, name: string) {
    const service = portal.getByText(name, { exact: true }).filter({ visible: true }).first();
    if (!(await service.isVisible())) {
        await serviceSearch(portal).first().fill(name);
    }
    await service.waitFor();
    const [page] = await Promise.all([
        context.waitForEvent("page", { timeout: 20000 }),
        service.click(),
    ]);
    await page.waitForLoadState("domcontentloaded");
    await verifySession(page);
    return page;
}

// Sólo se elige una representación si ARCA ofrece el CUIT exacto. Cada
// servicio abre su propia sesión y puede pedir que se vuelva a seleccionarlo.
export async function selectRepresentedClient(page: Page, task: ArcaPortalTask, loginCuit: string) {
    if (task.cuit === loginCuit) return;
    const formatted = `${task.cuit.slice(0, 2)}-${task.cuit.slice(2, 10)}-${task.cuit.slice(10)}`;
    const exactCuit = new RegExp(`(?:^|[^0-9])(?:${task.cuit}|${formatted})(?:[^0-9]|$)`);
    if (new URL(page.url()).origin === "https://siapweb.cloud.afip.gob.ar") {
        // Portal IVA separa el usuario autenticado del CUIT representado.
        const active = page.getByText(
            new RegExp(`representando\\s+a\\s*:\\s*[^\\[]*\\[\\s*CUIT\\s*:?\\s*(?:${task.cuit}|${formatted})\\s*\\]`, "i"),
        ).filter({ visible: true });
        if (await active.count() === 1) return;
        const relation = page.locator('[href*="#/changeRelation"]:visible');
        await traceStep("portal-open-representation", () => relation.click());
        await traceStep("portal-wait-chooser", () => page.waitForURL((url) => url.hash.split("?")[0] === "#/changeRelation"));
        const target = page.getByText(
            new RegExp(`\\[\\s*CUIT\\s*:?\\s*(?:${task.cuit}|${formatted})\\s*\\]$`, "i"),
        ).filter({ visible: true });
        await traceStep("portal-find-company", () => target.first().waitFor());
        if (await target.count() !== 1) throw new ArcaBrowserError("REPRESENTATION_REQUIRED");
        await traceStep("portal-select-company", () => target.click());
        await traceStep("portal-wait-return", () => page.waitForURL((url) => url.origin === "https://siapweb.cloud.afip.gob.ar"
            && url.hash.split("?")[0] !== "#/changeRelation"));
        await traceStep("portal-confirm-company", () => active.waitFor());
        await verifySession(page);
        return;
    }
    const chooser = page.locator("select:visible").filter({ has: page.locator("option").filter({ hasText: exactCuit }) });
    const roleOption = page.getByRole("option", { name: exactCuit });
    const representation = page.getByRole("combobox", { name: /represent|contribuyente|cuit/i });
    const representedAction = page.getByText("Seleccionar representado", { exact: true });
    const accountMenu = page.locator("#e-navbar-dropdown-toggle");
    const representedRow = page.getByRole("radio", { name: exactCuit })
        .or(page.getByRole("button", { name: exactCuit }))
        .or(page.getByRole("link", { name: exactCuit }));
    const selection = page.getByRole("button", { name: /^(aceptar|continuar|confirmar|ingresar)$/i });
    try {
        await chooser.or(representation).or(roleOption).or(accountMenu).or(representedRow).first().waitFor({ timeout: 15000 });
        if (await accountMenu.isVisible()) {
            await accountMenu.click();
            await representedAction.click();
        }
        await chooser.or(representation).or(roleOption).or(representedRow).first().waitFor({ timeout: 15000 });
        if (await chooser.count() === 1) {
            const option = chooser.locator("option").filter({ hasText: exactCuit });
            if (await option.count() !== 1) throw new Error();
            const label = await option.textContent();
            if (!label) throw new Error();
            await chooser.selectOption({ label: label.trim() });
        } else if (await representedRow.count() === 1) {
            await representedRow.click();
        } else {
            if (await representation.count() === 1) await representation.click();
            await roleOption.click();
        }
        if (await selection.count() === 1 && await selection.isVisible()) await selection.click();
        await verifySession(page);
        // Una opción del listado no prueba quién quedó activo. Se requiere
        // que el servicio muestre el CUIT en su contexto fuera del selector.
        const active = page.locator("header, nav, [role=banner], h1, h2").filter({ hasText: exactCuit });
        await active.first().waitFor({ timeout: 15000 });
        const contexts = await active.evaluateAll((elements) => elements
            .filter((element) => element.getClientRects().length > 0)
            .map((element) => {
                const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                const visible: string[] = [];
                while (walker.nextNode()) {
                    const parent = walker.currentNode.parentElement;
                    if (!parent?.getClientRects().length || getComputedStyle(parent).visibility !== "visible") continue;
                    if (parent.closest("select, [role=listbox], [role=option], [role=menu], [hidden], [aria-hidden=true]")) continue;
                    visible.push(walker.currentNode.textContent ?? "");
                }
                return visible.join(" ");
            }));
        if (!contexts.some((text) => exactCuit.test(text))) throw new Error();
    } catch (error) {
        if (error instanceof ArcaBrowserError) throw error;
        throw new ArcaBrowserError("REPRESENTATION_REQUIRED");
    }
}

/**
 * Espera del archivo exportado. ARCA puede tardar más de un minuto en armar
 * exportaciones grandes (p. ej., percepciones de un mes con muchos
 * comprobantes): se espera hasta 3 minutos, sin pasar el plazo de la tarea
 * (con 15 s de margen para registrar el resultado) y nunca menos de 45 s.
 */
export function exportWaitMs(now: number, deadline: number = Infinity): number {
    return Math.max(EXPORT_WAIT_MIN_MS, Math.min(EXPORT_WAIT_MAX_MS, deadline - now - 15_000));
}
const EXPORT_WAIT_MIN_MS = 45_000;
const EXPORT_WAIT_MAX_MS = 180_000;
const exportWait = () => exportWaitMs(Date.now(), execution.getStore()?.options.deadline ?? Infinity);

async function exportedFile(context: BrowserContext, page: Page, click: (download: Promise<Download>) => Promise<unknown>) {
    // Algunos exportadores abren otra pestaña. Capturamos el archivo en ambas.
    let resolveDownload!: (download: Download) => void;
    const downloadPromise = new Promise<Download>((resolve) => { resolveDownload = resolve; });
    const onDownload = (download: Download) => resolveDownload(download);
    const onPage = (popup: Page) => popup.on("download", onDownload);
    page.on("download", onDownload);
    context.on("page", onPage);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await click(downloadPromise);
        const download = await Promise.race([
            downloadPromise,
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ArcaBrowserError("ARCA_TIMEOUT_EXPORT")), exportWait()); }),
        ]);
        if (await download.failure()) fail("ARCA_DOWNLOAD", "export-download");
        const path = await download.path();
        if (!path) fail("ARCA_DOWNLOAD", "export-download");
        const bytes = await readFile(path);
        if (!bytes.length || bytes.length > MAX_EXPORT_BYTES) fail("ARCA_FORMAT", "export-size");
        return bytes.toString("base64");
    } finally {
        if (timer) clearTimeout(timer);
        page.off("download", onDownload);
        context.off("page", onPage);
    }
}

/**
 * Exportaciones que ARCA abre en la pestaña en lugar de descargarlas («Exportar
 * a Texto» de la versión anterior de Mis Retenciones: text/plain sin
 * Content-Disposition, observado el 14/11/2026). Se pide la misma dirección
 * del enlace desde la página, con su sesión, y se toman los bytes tal como
 * llegan; sirve igual si ARCA la entrega como adjunto.
 */
async function linkedExport(page: Page, target: URL) {
    const result = await page.evaluate(async ({ url, limit, wait }) => {
        try {
            const response = await fetch(url, { credentials: "include", signal: AbortSignal.timeout(wait) });
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (bytes.length > limit) return { status: response.status, type: "", data: "", size: bytes.length };
            let binary = "";
            for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            return { status: response.status, type: response.headers.get("content-type") ?? "", data: btoa(binary), size: bytes.length };
        } catch (error) {
            return { status: 0, type: error instanceof Error ? error.name : "", data: "", size: 0 };
        }
    }, { url: target.href, limit: MAX_EXPORT_BYTES, wait: exportWait() });
    if (result.status === 0) {
        if (result.type === "TimeoutError") throw new ArcaBrowserError("ARCA_TIMEOUT_EXPORT");
        fail("ARCA_DOWNLOAD", "export-request");
    }
    if (result.status !== 200) fail("ARCA_DOWNLOAD", "export-status");
    if (!result.size || result.size > MAX_EXPORT_BYTES) fail("ARCA_FORMAT", "export-size");
    // Una sesión vencida responde con una página, no con el archivo.
    if (!/^text\/plain\b/i.test(result.type)) {
        await page.reload({ waitUntil: "domcontentloaded" });
        await verifySession(page);
        fail("ARCA_DOWNLOAD", "export-content");
    }
    return result.data;
}

const LIVA_ORIGIN = "https://liva.afip.gob.ar";
const draftNotice = /\bborrador\s+(?:sin\s+presentar|pendiente\s+de\s+presentaci[oó]n|abierto)\b/i;

// Solo aceptar una referencia mensual inequívoca. No confundir fechas de día completo con períodos.
function draftMonth(text: string) {
    const refs = [...text.matchAll(/(?<![\d/-])(?:(0[1-9]|1[0-2])[/-](20\d{2})|(20\d{2})[/-](0[1-9]|1[0-2]))(?![\d/-])/g)];
    const months = new Set(refs.map(m => (m[1] ?? m[4]) + "/" + (m[2] ?? m[3])));
    return months.size === 1 ? [...months][0] : null;
}

function verifiedLedger(text: string, url: string, cuit: string) {
    const ids = text.match(/\b\d{2}-?\d{8}-?\d\b/g) ?? [];
    return new URL(url).origin === LIVA_ORIGIN && ids.length > 0 &&
        ids.every(id => id.replace(/-/g, "") === cuit);
}

/** Portal IVA → Nueva declaración jurada → período. */
export async function openPeriod(page: Page, period: string) {
    await traceStep("portal-open-periods", () => page.getByRole("button", { name: /nueva\.declaracion\.alt|^ingresar$/i }).first().click());
    await traceStep("portal-select-period", () => page.getByRole("combobox").selectOption({ label: period }));
    await traceStep("portal-validate-period", () => page.getByRole("button", { name: /validar\.periodo|^continuar$/i }).click());
}

export async function openLedger(page: Page, task: ArcaPortalTask, retried=false) {
    const period = `${String(task.month).padStart(2, "0")}/${task.year}`;
    await openPeriod(page, period);
    await traceStep("portal-open-ledger", () => page.getByRole("button", { name: /btn\.home\.liva|^libro iva digital$/i }).click());
    await traceStep("portal-wait-ledger", () => observe(page, "LEDGER", timeout => page.waitForURL((url) => url.origin === LIVA_ORIGIN, { timeout })));
    await page.waitForLoadState("domcontentloaded");
    // Una de las tres pantallas conocidas: bloqueo por otro borrador, datos iniciales o menú de libros.
    await traceStep("ledger-wait-screen", () => observe(page, "LEDGER", timeout => page.getByText(draftNotice).or(page.getByText(/datos iniciales|libro ventas|libro compras/i))
        .or(page.locator('a[href*="verVentas.do"],a[href*="verCompras.do"]')).filter({visible:true}).first().waitFor({ timeout })));
    await verifySession(page);
    const text = await page.locator("body").innerText();
    if (draftNotice.test(text)) {
        const notice = text.replace(/\s+/g, " ").split(draftNotice)[1] ?? "";
        const reference = /^(?:,?\s*(?:correspondiente\s+a\s+|para\s+|de\s+|del\s+)?(?:el\s+|otro\s+)?per[ií]odo(?: fiscal)?\s*[:(]?\s*)(\d{2}[/-]\d{4}|\d{4}[/-]\d{2})\b/i.exec(notice);
        const draft = draftMonth(text);
        if (!draft || !reference || draftMonth(reference[1]) !== draft || !verifiedLedger(text, page.url(), task.cuit))
            fail("ARCA_DRAFT_OTHER_PERIOD", "ledger-unverified-draft");
        if (draft === period) {
            const resume = page.locator('a,button,[role="button"]').filter({ hasText: /^\s*(?:continuar|retomar|abrir) (?:el )?borrador\s*$/i }).filter({visible:true});
            if (await resume.count() === 1) await traceStep("ledger-resume-draft", () => resume.click());
            else if (!await page.locator('a[href*="verVentas.do"],a[href*="verCompras.do"]').filter({visible:true}).count())
                fail("ARCA_DRAFT_OTHER_PERIOD", "ledger-resume-unavailable");
            return;
        }
        if (retried || task.keepDrafts === "ALL" || task.keepDrafts?.includes(draft) || !task.initialData) fail("ARCA_DRAFT_OTHER_PERIOD", "ledger-discard-not-allowed");
        try {
            await traceStep("ledger-draft-operation", () => discardOtherDraft(page, draft, task.cuit));
        } catch (error) {
            if (error instanceof Error && error.name === "TimeoutError")
                fail("ARCA_DRAFT_OTHER_PERIOD", "ledger-discard-unconfirmed");
            throw error;
        }
        await openLedger(page,task,true);
        return;
    }
    const initial = new URL(page.url()).pathname.endsWith("/verDatosInicialesPresentacion.do")
        || (/datos iniciales/i.test(text) && /con movimientos/i.test(text));
    if (initial && task.originalOnly && /rectificativ/i.test(text)) fail("ARCA_FILING_NOT_ORIGINAL", "ledger-initial-amended");
    if (initial) await traceStep("ledger-initial-data", () => fillInitialData(page, task.initialData));
}

async function discardOtherDraft(page: Page, draft: string, cuit: string) {
    await traceStep("ledger-discard-draft", () => page.locator('button,a,[role="button"]').filter({hasText:/^\s*(?:descartar|eliminar) (?:el )?borrador(?: de libro iva)?\s*$/i})
        .or(page.getByRole("button",{name:/^(?:descartar|eliminar) (?:el )?borrador(?: de libro iva)?$/i})).filter({visible:true}).click());
    const dialog = page.getByRole("dialog").filter({ hasText: /desea descartar el borrador/i });
    const confirmation = await dialog.innerText();
    const current = await page.locator("body").innerText();
    if (!verifiedLedger(current, page.url(), cuit) || draftMonth(confirmation) !== draft || draftMonth(current) !== draft)
        fail("ARCA_DRAFT_OTHER_PERIOD","ledger-confirm-period");
    execution.getStore()!.mutated = true;
    await traceStep("ledger-confirm-discard", () => dialog.getByRole("button", { name: /^descartar borrador$/i }).click());
    await traceStep("ledger-wait-discarded", () => page.waitForURL((url) => url.origin === LIVA_ORIGIN && url.pathname.endsWith("/borradorEliminado.jsp")));
    console.warn("[arca-sync] other draft discarded");
    await traceStep("ledger-back-portal", () => page.getByRole("button", { name: /^continuar$/i }).click());
    await traceStep("ledger-wait-portal", () => page.waitForURL((url) => url.origin === "https://siapweb.cloud.afip.gob.ar"));
}

async function fillInitialData(page: Page, data: ArcaDownloadTask["initialData"]) {
    if (!data) fail("ARCA_INITIAL_DATA_REQUIRED", "ledger-initial-data");
    await traceStep("initial-with-movements", () => page.getByText("Con Movimientos", { exact: true }).click());
    const none = OPERATION_FIELDS.every((field) => !data[field]);
    const wanted: Array<[string, boolean]> = [...OPERATION_FIELDS.map((field) => [OPERATION_LABELS[field], data[field]] as [string, boolean]), [NO_OPERATIONS_LABEL, none]];
    for (const [label, checked] of wanted) {
        const box = page.getByLabel(label, { exact: true });
        // Las casillas reales están ocultas detrás de su rótulo: se marca con el rótulo.
        if (await box.isChecked() !== checked) await traceStep("initial-operation", () => page.getByText(label, { exact: true }).click());
        if (await box.isChecked() !== checked) fail("ARCA_PAGE", "initial-operation-state");
    }
    if (data.nonTaxedOrExempt && data.creditComputation) {
        // Selector con estilo propio: el <select> real está oculto.
        const select = page.locator("select").filter({ has: page.locator("option", { hasText: CREDIT_COMPUTATION_LABELS.GLOBAL }) }).first();
        await traceStep("initial-credit", () => select.selectOption({ label: CREDIT_COMPUTATION_LABELS[data.creditComputation!] }, { force: true }));
    }
    execution.getStore()!.mutated = true;
    await traceStep("initial-continue", () => page.getByRole("button", { name: /^continuar$/i }).click());
    await traceStep("initial-wait-menu", () => page.waitForURL((url) => !url.pathname.endsWith("/verDatosInicialesPresentacion.do")));
    console.warn("[arca-sync] initial data completed");
}

/**
 * «Importar desde ARCA» trae al borrador los comprobantes registrados del mes,
 * conservando los ya incluidos. Devuelve cuántos encontró ARCA.
 */
async function importFromArca(page: Page, task: ArcaDownloadTask, optional = false) {
    const dates = periodDates(task);
    await traceStep("ledger-open-import", () => page.getByRole("button", { name: "Importar", exact: true }).first().click());
    const fromArca = page.getByRole("link", { name: /importar desde arca/i });
    if (optional && !(await fromArca.count())) {
        console.warn("[arca-sync] turiva tab without arca import");
        return 0;
    }
    await traceStep("ledger-import-arca", () => fromArca.click());
    const dialog = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: /importar desde arca/i }) });
    await traceStep("ledger-import-dialog", () => dialog.waitFor());
    const filter = await dialog.innerText();
    if (!filter.includes(dates.start) || !filter.includes(dates.end)) fail("ARCA_PERIOD", "ledger-import-filter");
    const keep = dialog.locator("select").filter({ has: page.locator("option", { hasText: /conservar el comprobante/i }) });
    if (await keep.count()) await keep.first().selectOption({ label: "Conservar el comprobante previamente incluído" }, { force: true });
    execution.getStore()!.mutated = true;
    await traceStep("ledger-import-start", () => dialog.getByRole("button", { name: "Importar", exact: true }).click());
    const history = page.getByRole("dialog").filter({ hasText: /historial de importaciones/i });
    await traceStep("ledger-import-history", () => observe(page, "IMPORT", timeout => history.waitFor({ timeout })));
    for (let attempt = 0; attempt < 80; attempt++) {
        if (Date.now() >= (execution.getStore()?.options.deadline ?? Infinity)) break;
        const text = await history.innerText();
        if (/comprobantes electr[oó]nicos encontrados:\s*\d+/i.test(text) && /procesada/i.test(text)) {
            const found = Number(/encontrados:\s*(\d+)/i.exec(text)![1]);
            await history.getByRole("button", { name: /^cerrar$/i }).first().click();
            return found;
        }
        if (/error|rechazad/i.test(text) && !/en proceso|pendiente/i.test(text)) fail("ARCA_DOWNLOAD", "ledger-import-failed");
        await page.waitForTimeout(3000);
        const refresh = history.getByRole("button", { name: /^actualizar$/i });
        if (await refresh.count()) await refresh.first().click();
    }
    throw new ArcaBrowserError("ARCA_TIMEOUT_IMPORT");
}

async function invoiceFiles(context: BrowserContext, portal: Page, task: ArcaDownloadTask, loginCuit: string, ledgerTimeout: number): Promise<ArcaDownloadResult> {
    const page = await atStage("SERVICE", () => openService(context, portal, "Portal IVA"));
    await atStage("REPRESENTATION", () => selectRepresentedClient(page, task, loginCuit));
    // Esperar en Portal IVA sin cambiar de fuente ni repetir acciones sobre el borrador.
    page.setDefaultTimeout(ledgerTimeout);
    await atStage("LEDGER", () => openLedger(page, task));
    page.setDefaultTimeout(Math.min(ledgerTimeout, 35000));
    // Los accesos a los libros no tienen nombre accesible en IVA Simple: se usan sus direcciones.
    const book = task.source === "SALES"
        ? page.locator('a[href*="verVentas.do"]').or(page.getByRole("link", { name: /Libro Ventas Registr/ }))
        : page.locator('a[href*="verCompras.do"]').or(page.getByRole("link", { name: /Libro Compras Registr/ }));
    await atStage("BOOK", async () => {
        const link=book.filter({visible:true}).first();
        await traceStep("ledger-wait-book", () => observe(page, "BOOK", timeout => link.waitFor({ timeout })));
        await traceStep("ledger-open-book", () => link.click());
    });
    await page.waitForLoadState("domcontentloaded");
    await verifySession(page);
    const period = `${String(task.month).padStart(2, "0")}/${task.year}`;
    if (!(await page.locator("body").innerText()).includes(period)) fail("ARCA_PERIOD", "portal-ledger-period");
    const general = await downloadBookTab(context, page, task);
    const singleBook = (file: string | null): ArcaDownloadResult => file
        ? { files: [{ file, format: "PORTAL_CSV" }], empty: false } : { files: [], empty: true };
    if (!task.initialData?.turiva) return singleBook(general);
    const sales = task.source === "SALES";
    const tab = page.getByRole("link", { name: sales ? /^ventas por turiva$/i : /^(compras por )?turiva$/i });
    const href = await traceStep("ledger-turiva-find", () => tab.getAttribute("href")).catch(async (error) => {
        if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
        // Compras puede no tener la pestaña: el libro general ya es completo. Si la pantalla
        // nombra TurIVA de otra forma, no se saltea: podrían faltar comprobantes.
        if (!sales && !/turiva/i.test(await page.locator("body").innerText())) return null;
        return fail("ARCA_TURIVA_TAB", "ledger-turiva-missing");
    });
    if (!sales && href === null) {
        console.warn("[arca-sync] purchases without turiva tab");
        return singleBook(general);
    }
    if (!href) fail("ARCA_PAGE", "ledger-turiva-link");
    const target = new URL(href, page.url());
    if (target.origin !== LIVA_ORIGIN || target.pathname !== new URL(page.url()).pathname || !target.search || target.href === page.url()
        || (sales && target.searchParams.get("t") !== "32")) fail("ARCA_PAGE", "ledger-turiva-tab");
    await traceStep("ledger-turiva-open", () => tab.click());
    await traceStep("ledger-turiva-wait", () => page.waitForURL(target.href, { waitUntil: "domcontentloaded" }));
    await verifySession(page);
    if (!(await page.locator("body").innerText()).includes(period)) fail("ARCA_PERIOD", "ledger-turiva-period");
    // No se vio si la pestaña de compras ofrece «Importar desde ARCA»: sin esa opción vale lo que muestra.
    const special = await downloadBookTab(context, page, task, !sales);
    if (!special) return singleBook(general);
    const category = sales ? "SALES" : "PURCHASES";
    try {
        const second = portalBookBytes(Buffer.from(special, "base64"), category, true);
        if (!general) return singleBook(special);
        const first = portalBookBytes(Buffer.from(general, "base64"), category, false);
        if (first.length + second.length + 2 > MAX_EXPORT_BYTES) fail("ARCA_FORMAT", "export-size");
        return singleBook(Buffer.concat([first, Buffer.from("\r\n"), second]).toString("base64"));
    } catch { return fail("ARCA_FORMAT", "ledger-turiva-format"); }
}

async function downloadBookTab(context: BrowserContext, page: Page, task: ArcaDownloadTask, importOptional = false) {
    // «Importar desde ARCA…» vive oculto en el desplegable «Importar» hasta abrirlo.
    if (await page.getByRole("button", { name: "Importar", exact: true }).count()) {
        const found = await atStage("IMPORT", () => importFromArca(page, task, importOptional));
        await page.reload({ waitUntil: "domcontentloaded" });
        await verifySession(page);
        if (found === 0 && /mostrando 0 registros de un total de 0/i.test(await page.locator("body").innerText())) return null;
    }
    const csv = page.getByRole("button", { name: /^(csv|exportar como csv)$/i });
    return atStage("EXPORT", () => exportedFile(context, page, () => csv.first().click()));
}

const VOUCHERS_ORIGIN = "https://fes.afip.gob.ar";

/**
 * Mis Comprobantes es sólo consulta: no abre ni modifica una declaración. Se
 * usa para los clientes monotributistas, que no presentan IVA.
 */
async function selectVoucherTaxpayer(page: Page, task: ArcaDownloadTask, loginCuit: string) {
    const menu = page.locator('a[href="comprobantesEmitidos.do"]');
    const row = page.getByRole("link").filter({ hasText: dashedCuit(task.cuit) });
    await traceStep("vouchers-wait-chooser", () => menu.or(row).first().waitFor());
    if (!(await menu.isVisible())) {
        // La persona con la que se ingresó figura dos veces (actual y elegible).
        const options = await row.count();
        if (options < 1 || (task.cuit !== loginCuit && options !== 1)) fail("REPRESENTATION_REQUIRED", "vouchers-find-taxpayer");
        await traceStep("vouchers-select-taxpayer", () => row.last().click());
        await traceStep("vouchers-wait-menu", () => menu.waitFor());
    }
    await verifySession(page);
    if (task.cuit === loginCuit) return;
    const header = await page.locator("#usernav").innerText();
    const active = new RegExp(`representando\\s+a\\s*:[^\\[]*\\[\\s*${dashedCuit(task.cuit)}\\s*\\]`, "i");
    if (!active.test(header)) fail("REPRESENTATION_REQUIRED", "vouchers-confirm-taxpayer");
}

async function voucherFiles(context: BrowserContext, portal: Page, task: ArcaDownloadTask, loginCuit: string): Promise<ArcaDownloadResult> {
    const page = await atStage("SERVICE", () => openService(context, portal, "Mis Comprobantes"));
    if (new URL(page.url()).origin !== VOUCHERS_ORIGIN) fail("ARCA_PAGE", "vouchers-origin");
    await atStage("REPRESENTATION", () => selectVoucherTaxpayer(page, task, loginCuit));
    const sales = task.source === "SALES";
    await report("QUERY");
    await traceStep("vouchers-open-query", () => page.locator(`a[href="${sales ? "comprobantesEmitidos.do" : "comprobantesRecibidos.do"}"]`).click());
    const { start, end } = periodDates(task);
    const range = `${start} - ${end}`;
    const dates = page.locator("#fechaEmision");
    await traceStep("vouchers-fill-period", async () => {
        await dates.click();
        await dates.press("ControlOrMeta+A");
        await dates.pressSequentially(range);
        await dates.press("Enter");
    });
    if ((await dates.inputValue()).trim() !== range) fail("ARCA_PERIOD", "vouchers-period-field");
    await traceStep("vouchers-submit-query", () => page.locator("#buscarComprobantes").click());
    const results = page.locator("#tabResultados");
    const outcome = results.locator(".dataTables_info:visible, .dataTables_empty:visible");
    await traceStep("vouchers-wait-results", () => outcome.first().waitFor({ timeout: 45000 }));
    await verifySession(page);
    // ARCA informa el filtro que aplicó: se exige el período y el CUIT del cliente.
    const applied = (await results.locator(".panel").filter({ hasText: "Filtro Aplicado" }).first().innerText()).replace(/\s+/g, " ");
    if (!new RegExp(`${sales ? "Emisor" : "Receptor"}\\s*:\\s*${task.cuit}(?!\\d)`).test(applied)) fail("REPRESENTATION_REQUIRED", "vouchers-applied-taxpayer");
    if (!applied.includes(`Fecha del Comprobante: ${start} a ${end}`)) fail("ARCA_PERIOD", "vouchers-applied-period");
    if (await results.locator(".dataTables_empty:visible").count()) {
        console.warn("[arca-sync] empty step=vouchers-results");
        return { files: [], empty: true };
    }
    const file = await atStage("EXPORT", () => exportedFile(context, page,
        () => traceStep("vouchers-export", () => results.locator('button[title="Exportar como CSV"]').click())));
    return { files: [{ file, format: "MIS_COMPROBANTES" }], empty: false };
}

const LEGACY_TAX_ORIGIN = "https://seti.afip.gob.ar";
const isLegacyTaxPage = (url: URL) => url.origin === LEGACY_TAX_ORIGIN
    && url.pathname === "/misret/consultaMisRetenciones.do";

async function openLegacyTaxPage(context: BrowserContext, page: Page) {
    if (isLegacyTaxPage(new URL(page.url()))) return page;
    const isLegacyService = (url: URL) => url.origin === LEGACY_TAX_ORIGIN
        && url.pathname.startsWith("/misret/");
    const legacy = Promise.any([
        page.waitForURL(isLegacyService).then(() => page),
        context.waitForEvent("page").then(async (popup) => {
            await popup.waitForURL(isLegacyService);
            return popup;
        }),
    ]).catch((error: AggregateError) => {
        if (error.errors.every((cause) => cause instanceof Error && cause.name === "TimeoutError")) {
            throw new ArcaBrowserError("ARCA_TIMEOUT_SERVICE");
        }
        throw error;
    });
    const [result] = await Promise.all([
        legacy,
        page.getByText(/^(?:click|clic) aqu[ií]$/i).click(),
    ]);
    await verifySession(result);
    if (!isLegacyTaxPage(new URL(result.url()))) {
        await result.getByText("Impositivas", { exact: true }).click();
        await result.waitForURL(isLegacyTaxPage);
    }
    return result;
}

const LEGACY_TAX_FORM = `${LEGACY_TAX_ORIGIN}/misret/consultaMisRetenciones.do?method=getForm`;

/**
 * Versión anterior de Mis Retenciones. Los campos se ubican por su nombre en
 * el formulario: los rótulos traen espacios duros y el propio formulario
 * oculta los tipos que no corresponden al impuesto elegido (con 216 sólo deja
 * «Retención», ya marcada).
 */
async function legacyTaxFiles(context: BrowserContext, page: Page, task: ArcaDownloadTask): Promise<ArcaDownloadResult> {
    const { start, end } = periodDates(task);
    const startField = start.replaceAll("/", "");
    const endField = end.replaceAll("/", "");
    const kind = task.source === "RETENTIONS" ? "Retencion" : "Percepcion";
    const codes = task.source === "RETENTIONS" ? ["216", "767"] : ["767"];
    const files: ArcaFile[] = [];

    for (const [index, code] of codes.entries()) {
        // Cada consulta parte del formulario limpio, sin depender del historial.
        if (index) await traceStep("tax-reopen-form", () => page.goto(LEGACY_TAX_FORM, { waitUntil: "domcontentloaded" }));
        await verifySession(page);
        const form = page.locator('form[name="formulario"]');
        await atStage("REPRESENTATION", async () => {
            const cuit = form.locator('select[name="cuitRetenido"]');
            await traceStep("tax-wait-form", () => cuit.waitFor());
            const target = cuit.locator("option").filter({ hasText: new RegExp(`^\\s*(?:${task.cuit}|${dashedCuit(task.cuit)})\\s*$`) });
            // Quien ingresó con su propia clave figura dos veces con el mismo CUIT; el resultado se comprueba después.
            if (await target.count() < 1) fail("REPRESENTATION_REQUIRED", "tax-find-taxpayer");
            const value = await target.first().getAttribute("value");
            if (!value) fail("REPRESENTATION_REQUIRED", "tax-find-taxpayer");
            await traceStep("tax-select-taxpayer", () => cuit.selectOption({ value }));
            if (await cuit.inputValue() !== value) fail("REPRESENTATION_REQUIRED", "tax-confirm-taxpayer");
        });
        await report("QUERY");
        const tax = form.locator("select#impuestos");
        const option = tax.locator("option").filter({ hasText: new RegExp(`^\\s*${code}\\s*[-–—]`) });
        if (await option.count() !== 1) fail("ARCA_PAGE", "tax-find-code");
        const value = await option.getAttribute("value");
        if (!value) fail("ARCA_PAGE", "tax-find-code");
        await traceStep("tax-select-code", () => tax.selectOption({ value }));

        const radio = form.locator(`input[type="radio"][name="retencionPercepcion"][value="${kind}"]`);
        if (await radio.count() !== 1) fail("ARCA_PAGE", "tax-kind-fields");
        if (await radio.isVisible()) await traceStep("tax-select-kind", () => radio.check());
        // Oculto y sin marcar: el impuesto no admite ese tipo de consulta.
        if (!(await radio.isChecked())) fail("ARCA_PAGE", "tax-kind-unavailable");

        const from = form.locator('input[name="fechaRetencionDesde"]');
        const to = form.locator('input[name="fechaRetencionHasta"]');
        if (await from.count() !== 1 || await to.count() !== 1) fail("ARCA_PAGE", "tax-date-fields");
        await traceStep("tax-fill-start", () => from.fill(startField));
        await traceStep("tax-fill-end", () => to.fill(endField));
        if (await from.inputValue() !== startField || await to.inputValue() !== endField) fail("ARCA_PERIOD", "tax-period-fields");

        // La respuesta llega por POST a la misma dirección, sin parámetros.
        await traceStep("tax-submit-query", () => Promise.all([
            page.waitForURL((url) => isLegacyTaxPage(url) && url.search === "", { waitUntil: "domcontentloaded" }),
            form.locator('input[type="submit"]').click(),
        ]));
        await verifySession(page);

        const result = (await page.locator("body").innerText()).replace(/\s+/g, " ");
        // Sin datos, ARCA no muestra el encabezado de la consulta.
        if (/no se han encontrado datos para esta consulta/i.test(result)) {
            console.warn(`[arca-sync] empty step=tax-results tax=${code}`);
            continue;
        }
        if (!new RegExp(`CUIT del Retenido\\s*:\\s*${task.cuit}(?!\\d)`, "i").test(result)) fail("REPRESENTATION_REQUIRED", "tax-result-taxpayer");
        if (!new RegExp(`Fecha desde de la ret\\./perc\\.\\s*:\\s*${start}(?!\\d)`, "i").test(result)
            || !new RegExp(`Fecha hasta de la ret\\./perc\\.\\s*:\\s*${end}(?!\\d)`, "i").test(result)) fail("ARCA_PERIOD", "tax-result-period");
        if (!new RegExp(`Impuesto retenido\\s*:\\s*${code}\\s*-`, "i").test(result)) fail("ARCA_PAGE", "tax-result-code");

        const exportLink = page.getByRole("link", { name: "Exportar a Texto", exact: true });
        if (await exportLink.count() !== 1) fail("ARCA_PAGE", "tax-export-link");
        // La dirección del enlace repite la consulta: se comprueba antes de pedirla.
        const reference = /'([^']*consultaMisRetenciones\.do\?[^']*)'/.exec(await exportLink.getAttribute("href") ?? "")?.[1];
        if (!reference) fail("ARCA_PAGE", "tax-export-link");
        const target = new URL(reference, page.url());
        const query = target.searchParams;
        if (!isLegacyTaxPage(target) || query.get("method") !== "exportTexto") fail("ARCA_PAGE", "tax-export-link");
        if (query.get("cuitRetenido") !== task.cuit) fail("REPRESENTATION_REQUIRED", "tax-export-taxpayer");
        if (query.get("fechaRetencionDesde") !== startField || query.get("fechaRetencionHasta") !== endField) fail("ARCA_PERIOD", "tax-export-period");
        if (query.get("impuesto") !== code || query.get("retencionPercepcion") !== kind) fail("ARCA_PAGE", "tax-export-query");
        const file = await atStage("EXPORT", () => traceStep("tax-export", () => linkedExport(page, target)));
        files.push({ file });
    }
    return { files, empty: files.length === 0 };
}

async function taxFiles(context: BrowserContext, portal: Page, task: ArcaDownloadTask, loginCuit: string): Promise<ArcaDownloadResult> {
    const page = await atStage("SERVICE", () => openService(context, portal, "Mis Retenciones"));
    let legacyAvailable = task.cuit !== loginCuit || isLegacyTaxPage(new URL(page.url()));
    if (!legacyAvailable && task.source === "PERCEPTIONS") {
        // El mismo recorrido de la consulta manual sirve también para el titular.
        const previous = page.getByText(/^(?:click|clic) aqu[ií]$/i);
        const modern = page.getByRole("combobox", { name: "Impuesto *" });
        await atStage("SERVICE", () => previous.or(modern).filter({ visible: true }).first().waitFor());
        legacyAvailable = await previous.isVisible();
    }
    if (legacyAvailable) {
        const legacy = await atStage("SERVICE", () => openLegacyTaxPage(context, page));
        return legacyTaxFiles(context, legacy, task);
    }
    const files: ArcaFile[] = [];
    const codes = task.source === "RETENTIONS" ? ["216", "767"] : ["767"];
    for (const [index, code] of codes.entries()) {
        await report("QUERY");
        if (index) await traceStep("tax-modern-reopen", () => page.getByRole("button", { name: "Volver a Consultar", exact: true }).click());
        await traceStep("tax-modern-open-codes", () => page.getByRole("combobox", { name: "Impuesto *" }).click());
        await traceStep("tax-modern-select-code", () => page.getByRole("group", { name: "Impositivas", exact: true })
            .getByRole("option", { name: new RegExp(`^${code} -`) }).click());
        await traceStep("tax-modern-select-kind", () => page.getByRole("radio", { name: task.source === "RETENTIONS" ? "Retención" : "Percepción", exact: true }).check());
        const dates = page.getByPlaceholder("dd/mm/aaaa");
        const month = String(task.month).padStart(2, "0");
        // Mes en curso: hasta hoy. Con el 31/12 pedido el 26/12, esta pantalla no respondió.
        const today = scheduleDate(new Date());
        const last = today.year === task.year && today.month === task.month ? today.day : new Date(Date.UTC(task.year, task.month, 0)).getUTCDate();
        await traceStep("tax-modern-fill-dates", async () => {
            await dates.nth(0).fill("");
            await dates.nth(0).pressSequentially(`01${month}${task.year}`);
            await dates.nth(1).fill("");
            await dates.nth(1).pressSequentially(`${String(last).padStart(2, "0")}${month}${task.year}`);
            await dates.nth(1).press("Tab");
        });
        await traceStep("tax-modern-submit", () => page.getByRole("button", { name: "Consultar", exact: true }).click());
        await traceStep("tax-modern-wait-results", () => page.getByText("Resultados de la consulta", { exact: true }).waitFor());
        const noResults = page.getByRole("heading", { name: "No hay resultados para tu consulta", exact: true });
        const exportButton = page.getByRole("button", { name: /Exportar/ }).first();
        await traceStep("tax-modern-wait-outcome", () => noResults.or(exportButton).first().waitFor({ timeout: 30000 }));
        await verifySession(page);
        if (await noResults.isVisible()) continue;
        // Elegimos el formato de aplicativo, que conserva certificado y régimen.
        const file = await atStage("EXPORT", () => exportedFile(context, page, async (download) => {
            await exportButton.click();
            const application = page.getByText(/Exportar para Aplicativo|IVA SIMPLE/i).last();
            // La descarga directa y el menú asincrónico son dos resultados válidos del clic.
            const next = await Promise.race([
                download.then(() => "download"),
                application.waitFor({ state: "visible", timeout: exportWait() }).then(() => "menu"),
            ]);
            if (next === "menu") await application.click();
        }));
        files.push({ file });
    }
    return { files, empty: files.length === 0 };
}

export interface ArcaDownloadOptions {
    deadline?: number;
    onProgress?: (stage: ArcaTimeoutStage, retry: number) => Promise<void>;
    executablePath?: string;
    /** Sólo pruebas: permite interceptar la red del contexto antes de navegar. */
    prepareContext?: (context: BrowserContext) => Promise<unknown>;
}

export async function downloadArca(task: ArcaDownloadTask, options: ArcaDownloadOptions = {}): Promise<ArcaDownloadResult> {
    return execution.run({ options, mutated: false }, () => performDownload(task, options));
}

async function performDownload(task: ArcaDownloadTask, options: ArcaDownloadOptions): Promise<ArcaDownloadResult> {
    const books = task.source === "SALES" || task.source === "PURCHASES";
    return inArca(task, options, usesPortalIva(task.condition) && books ? 35000 : 20000, (context, portal, loginCuit) => atStage("QUERY", () => books
        // Regla del estudio: Monotributo consulta Mis Comprobantes; el resto,
        // el Portal IVA (también las sociedades representadas, vía IVA Simple).
        ? (usesPortalIva(task.condition) ? invoiceFiles(context, portal, task, loginCuit, options.prepareContext ? 4000 : 240_000) : voucherFiles(context, portal, task, loginCuit))
        : taxFiles(context, portal, task, loginCuit)));
}

/** Marca que ya se modificó algo en ARCA: desde ahí no se reintenta solo. */
export function markMutated() {
    execution.getStore()!.mutated = true;
}

/** Ingresa a ARCA con la clave del cliente en un contexto nuevo y ejecuta el trabajo. */
export async function runInArca<T>(task: ArcaPortalTask, options: ArcaDownloadOptions, timeout: number,
    work: (context: BrowserContext, portal: Page, loginCuit: string) => Promise<T>): Promise<T> {
    return execution.run({ options, mutated: false }, () => inArca(task, options, timeout, work));
}

async function inArca<T>(task: ArcaPortalTask, options: ArcaDownloadOptions, timeout: number,
    work: (context: BrowserContext, portal: Page, loginCuit: string) => Promise<T>): Promise<T> {
    const credential = credentialFor(task);
    let browser: Browser | undefined;
    try {
        browser = await chromium.launch({
            executablePath: options.executablePath ?? await lambdaChromium.executablePath(),
            args: options.executablePath ? [] : ["--disable-dev-shm-usage", "--no-zygote"],
            headless: true,
        });
        // Reautenticación limitada a un intento por fuente, siempre en contexto nuevo.
        for (let attempt = 0; attempt < 2; attempt++) {
            const context = await browser.newContext({ acceptDownloads: true, locale: "es-AR" });
            context.setDefaultTimeout(options.prepareContext ? 4000 : timeout);
            await options.prepareContext?.(context);
            try {
                const portal = await atStage("LOGIN", () => login(context, credential));
                return await work(context, portal, credential.cuit);
            } catch (error) {
                let cause = error;
                if (!(cause instanceof ArcaBrowserError) || cause.code.startsWith("ARCA_TIMEOUT_")) {
                    for (const page of context.pages()) {
                        try {
                            await verifySession(page);
                        } catch (sessionError) {
                            if (sessionError instanceof ArcaBrowserError) cause = sessionError;
                        }
                    }
                }
                if (attempt === 0 && !execution.getStore()?.mutated && cause instanceof ArcaBrowserError && cause.code === "ARCA_SESSION") continue;
                throw cause;
            } finally {
                await context.close();
            }
        }
        throw new ArcaBrowserError("ARCA_SESSION");
    } finally {
        await browser?.close();
    }
}

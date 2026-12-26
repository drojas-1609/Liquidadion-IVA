import type { BrowserContext, Route } from "playwright-core";

/**
 * ARCA simulado para probar el conector sin tocar el organismo. Todas las
 * personas, CUIT e importes son SINTÉTICOS. Las pantallas reproducen la
 * estructura observada el 14/11/2026 (sólo lo que el conector usa):
 *  - Mis Comprobantes (fes.afip.gob.ar/mcmp): selector de persona, consulta por
 *    rango de fechas (Enter cierra el calendario sin enviar la consulta), panel
 *    «Filtro Aplicado» y «Exportar como CSV»;
 *  - Portal IVA → IVA Simple (siapweb / liva, observado el 15/11/2026): elección
 *    de representado, período, bloqueo por borrador de otro período con
 *    «Descartar borrador», «Datos iniciales» con casillas ocultas tras su
 *    rótulo, menú con accesos sin nombre, «Importar → Importar desde ARCA…»
 *    con historial que pasa de «En proceso» a «Procesada» y exportación CSV;
 *  - carga del Libro IVA (observada el 21/12/2026): «Importar Archivos…», ajustes
 *    al crédito fiscal, apertura de otros conceptos y vista previa, cuyo botón
 *    «Finalizar registración y continuar» presenta el libro;
 *  - versión anterior de Mis Retenciones (seti.afip.gob.ar/misret): rótulos con
 *    espacios duros, radios que el propio formulario oculta según el impuesto,
 *    botón cuyo valor es «Consultar», resultado sin encabezado cuando no hay
 *    datos y «Exportar a Texto» que abre el contenido en la misma pestaña.
 */
export interface FakeArcaOptions {
    loginCuit: string;
    loginName: string;
    /** Personas que el usuario puede representar (además de sí mismo). */
    represented: Array<{ cuit: string; name: string }>;
    /** Persona que cada servicio muestra como activa; por defecto, la elegida. */
    activeOverride?: string;
    /** Rango que Mis Comprobantes dice haber aplicado; por defecto, el pedido. */
    appliedRangeOverride?: string;
    vouchers?: { emitidos?: Uint8Array | null; recibidos?: Uint8Array | null };
    /** Texto de la exportación por impuesto y tipo ("216:Retencion"); sin clave no hay datos. */
    taxExports?: Record<string, Uint8Array>;
    /** "inline": el texto se abre en la pestaña (observado). "download": llega como descarga. */
    taxExportMode?: "inline" | "download";
    /** La sesión de la versión anterior figura vencida. */
    legacySessionExpired?: boolean;
    modernTaxExport?: "direct" | "menu";
    /** Último día (AAAAMMDD) que la pantalla nueva acepta; con uno posterior no responde. */
    modernTaxLastDay?: string;
    /** Portal IVA / IVA Simple. */
    portal?: {
        stuck?: boolean;
        /** Borrador sin presentar de otro período ("MM/AAAA") que bloquea la entrada. */
        otherDraft?: string;
        draftNotice?: string;
        confirmPeriod?: string;
        resume?: boolean;
        /** Si el borrador del período ya existe, no se piden los datos iniciales. */
        draftExists?: boolean;
        iconsOnly?: boolean;
        /** El libro no muestra la pestaña TurIVA; con un texto, la muestra con ese rótulo. */
        noTurivaTab?: boolean | string;
        /** La pestaña TurIVA no ofrece «Importar desde ARCA». */
        noTurivaImport?: boolean;
        /** Comprobantes que «Importar desde ARCA» encuentra, por libro. */
        found?: { ventas?: number; compras?: number; turiva?: number };
        /** Contenido de la exportación CSV por libro. */
        books?: { ventas?: Uint8Array; compras?: Uint8Array; turiva?: Uint8Array };
        /** Carga del Libro IVA hasta la vista previa. */
        filing?: {
            /** Comprobantes que ya estaban en el borrador y no están en los archivos. */
            extra?: { ventas?: number; compras?: number };
            state?: string;
            /** «slow»: el archivo del libro queda procesándose. */
            reject?: "book" | "csv" | "slow";
            /** Cuadros de la apertura del débito: ingresado y de comprobantes. `stale`: hasta recargar muestra ceros. */
            openingTotals?: { own: string; books: string; stale?: boolean };
            debit?: string;
            credit?: string;
            /** Lo que ARCA muestra en «Importe Crédito Fiscal Computable Global». */
            computableGlobal?: string;
            /** Al presentar el Libro ARCA pasa a la declaración (F.2051); «stuck»: no responde. */
            submit?: "stuck";
            declaration?: { perceptions?: string; imported?: string; freeBalance?: string; freeLimit?: string; /** Guarda el saldo pero no sale de la pantalla. */ freeStays?: boolean; rows?: Array<[string, string]>; state?: string;
                /** «Adjuntar» como etiqueta de un campo suelto, sin campo en el diálogo hasta el clic. */
                attach?: "late";
                /** Después de importar sigue mostrando el total viejo, sin aviso, hasta salir de la sección y volver. */
                stale?: boolean;
                /** Renglones de la vista previa, si ARCA los cambia respecto de la determinación. */
                previewRows?: Array<[string, string]>;
                /** La declaración no abre «Retenciones y percepciones». */
                hang?: boolean;
                /** ARCA no responde después de «Aceptar». */
                present?: "stuck";
                /** CUIT que muestra el acuse, si no es el del contribuyente. */
                receiptCuit?: string;
                /** La fila de la declaración presentada no trae el ícono del VEP. */
                noVep?: boolean;
                /** El Libro ya está presentado: Portal IVA ofrece la declaración en borrador. «popup»: la abre en otra pestaña. */
                draft?: true | "popup";
            };
        };
    };
}

export interface FakeArcaLog {
    voucherQueries: Array<{ kind: string; range: string; cuit: string }>;
    taxQueries: Array<Record<string, string>>;
    taxExports: Array<Record<string, string>>;
    discardedDrafts: string[];
    initialData: Array<Record<string, unknown>>;
    portalImports: Array<{ book: string; keep: string; from: string; to: string }>;
    portalExports: string[];
    uploads: Array<{ screen: string; files: string[]; keep?: string; currency?: string }>;
    adjustments: string[][];
    proration: string[][];
    /** Clics que llegaron a «Finalizar registración y continuar»: vacío salvo en una presentación confirmada. */
    filed: string[];
    /** Cambios en el F.2051 y presentaciones aceptadas de la declaración (y clics en «Generar VEP»). */
    declaration: string[];
    presented: string[];
}

const dashed = (cuit: string) => `${cuit.slice(0, 2)}-${cuit.slice(2, 10)}-${cuit.slice(10)}`;
const html = (body: string, head = "") => `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>ARCA simulado</title>${head}</head><body>${body}</body></html>`;

export function fakeArca(options: FakeArcaOptions) {
    const log: FakeArcaLog = { voucherQueries: [], taxQueries: [], taxExports: [], discardedDrafts: [], initialData: [], portalImports: [], portalExports: [], uploads: [], adjustments: [], proration: [], filed: [], declaration: [], presented: [] };
    const people = [{ cuit: options.loginCuit, name: options.loginName }, ...options.represented];
    let voucherPerson = options.loginCuit;

    const loginPage = () => html(`
        <div id="uno"><label>CUIT <input type="number" id="cuit"></label><button type="button" id="sig">Siguiente</button></div>
        <div id="dos" hidden><label>Clave <input type="password" id="clave"></label><button type="button" id="ing">Ingresar</button></div>
        <script>
            document.getElementById("sig").onclick = () => { document.getElementById("uno").hidden = true; document.getElementById("dos").hidden = false; };
            document.getElementById("ing").onclick = () => { location.href = "https://portalcf.cloud.afip.gob.ar/portal/app/"; };
        </script>`);

    const portalPage = () => html(`
        <header>${options.loginName} [${dashed(options.loginCuit)}]</header>
        <input type="text" placeholder="¿Qué necesitás? | Buscá trámites y servicios">
        <nav>
            <a target="_blank" href="https://fes.afip.gob.ar/mcmp/jsp/index.do">Mis Comprobantes</a>
            <a target="_blank" href="https://mirequa-web.arca.gob.ar/">Mis Retenciones</a>
            <a target="_blank" href="https://siapweb.cloud.afip.gob.ar/iva/">Portal IVA</a>
        </nav>`);

    // ---- Mis Comprobantes ----
    const voucherHeader = () => {
        const shown = options.activeOverride ?? voucherPerson;
        const person = people.find((p) => p.cuit === shown) ?? { cuit: shown, name: "OTRA PERSONA" };
        const representing = shown === options.loginCuit ? "" : `<span class="nombre-activo"><small>REPRESENTANDO A: <b>${person.name}</b> [${dashed(person.cuit)}]</small></span>`;
        return `<div id="usernav"><span>${options.loginName} [${dashed(options.loginCuit)}]</span>${representing}</div>`;
    };
    const chooserPage = () => html(`
        <h2>Elegí una persona para ingresar</h2>
        <a class="panel actual" href="#" onclick="return false"><h3>${options.loginName} <small>${dashed(options.loginCuit)}</small></h3></a>
        <h4>REPRESENTAR A:</h4>
        ${people.map((p, i) => `<a class="panel panel-default hoverazul" href="#" onclick="location.href='setearContribuyente.do?idContribuyente=${i}';return false"><h3>${p.name} <small>${dashed(p.cuit)}</small></h3></a>`).join("")}`);
    const voucherMenu = () => html(`${voucherHeader()}
        <a href="comprobantesEmitidos.do"><h3>Emitidos</h3><p>Comprobantes Emitidos</p></a>
        <a href="comprobantesRecibidos.do"><h3>Recibidos</h3><p>Comprobantes Recibidos</p></a>`);
    const voucherQuery = (kind: "emitidos" | "recibidos") => {
        const file = options.vouchers?.[kind];
        const role = kind === "emitidos" ? "Emisor" : "Receptor";
        return html(`${voucherHeader()}
        <ul class="nav nav-tabs"><li class="active"><a href="#tabConsulta">Consulta</a></li><li><a href="#tabResultados">Resultados</a></li></ul>
        <div id="tabConsulta"><form onsubmit="return false">
            <label for="fechaEmision">Fecha del Comprobante</label><input type="text" id="fechaEmision" value="13/11/2026 - 13/11/2026" onkeydown="if (event.key === 'Enter') event.preventDefault()">
            <button type="submit" id="buscarComprobantes">Buscar</button>
        </form></div>
        <div id="tabResultados" hidden>
            <div class="panel panel-primary"><div class="panel-heading">Filtro Aplicado</div><ul><li id="filtroFecha"></li><li>${role}: <b>${voucherPerson}</b></li></ul></div>
            <button type="button" title="Exportar como CSV" id="csv">CSV</button>
            <table id="tablaDataTables"><tbody>${file ? "<tr><td>01/10/2026</td></tr>" : `<tr><td class="dataTables_empty">No existe información para los filtros ingresados</td></tr>`}</tbody></table>
            <div class="dataTables_info">${file ? "Mostrando registros 1 al 1 de un total de 1" : "Mostrando 0 registros de un total de 0"}</div>
        </div>
        <script>
            const override = ${JSON.stringify(options.appliedRangeOverride ?? null)};
            document.getElementById("buscarComprobantes").onclick = () => {
                const range = override || document.getElementById("fechaEmision").value;
                const [from, to] = range.split(" - ");
                document.getElementById("filtroFecha").innerHTML = "Fecha del Comprobante: <b>" + from + "</b>" + (to && to !== from ? " a <b>" + to + "</b>" : "");
                fetch("consulta.do?kind=${kind}&range=" + encodeURIComponent(document.getElementById("fechaEmision").value)).then(() => {
                    document.getElementById("tabConsulta").hidden = true;
                    document.getElementById("tabResultados").hidden = false;
                });
            };
            document.getElementById("csv").onclick = () => { location.href = "exportar.do?kind=${kind}"; };
        </script>`);
    };

    // ---- Mis Retenciones, versión anterior ----
    const legacyChrome = (content: string) => `<!doctype html><html><head><meta charset="windows-1252"><title>Mis Retenciones</title>
        <style>.inputbutton { text-transform: uppercase; }</style></head><body>
        <div>Usuario: ${dashed(options.loginCuit)} Autenticante: ARCA</div>${content}</body></html>`;
    // Quien ingresó figura dos veces en el selector (observado el 22/12/2026).
    const legacyForm = () => legacyChrome(`
        <form name="formulario" method="post" action="consultaMisRetenciones.do">
        <table>
            <tr><td>CUIT del retenido&nbsp; :&nbsp; </td><td><select name="cuitRetenido" id="cuitRetenido">
                <option value="">Seleccione una CUIT...</option>${[people.find((p) => p.cuit === options.loginCuit) ?? people[0], ...people].map((p) => `<option value="${p.cuit}">${p.cuit}</option>`).join("")}</select></td></tr>
            <tr><td>Impuesto retenido&nbsp; :&nbsp; </td><td><input type="text" name="impuesto" size="3" onchange="setRetencionPercepcion(formulario, impuesto.value)">
                <select id="impuestos" onchange="formulario.impuesto.value = this.value; setRetencionPercepcion(formulario, this.value)">
                    <option value=""></option><option value="216">216 - SIRE - IVA</option><option value="217">217 - SICORE-IMPTO.A LAS GANANCIAS</option>
                    <option value="767">767 - SICORE - RETENCIONES Y PERCEPC</option></select></td></tr>
            <tr><td>Retenci&oacute;n&nbsp; :&nbsp; <input type="radio" name="retencionPercepcion" value="Retencion"> &nbsp; Percepci&oacute;n&nbsp; <input type="radio" name="retencionPercepcion" value="Percepcion"></td>
                <td>Retenci&oacute;n y/o Percepci&oacute;n&nbsp; :&nbsp; <input type="radio" name="retencionPercepcion" value="RetencionPercepcion" checked></td></tr>
            <tr><td>Fecha Ret./Perc.&nbsp; :&nbsp; </td><td>Desde : <input type="text" name="fechaRetencionDesde" value="01012026"> Hasta : <input type="text" name="fechaRetencionHasta" value="14112026"> (ddMMaaaa)</td></tr>
            <tr><td>Fecha Comprobante&nbsp; :&nbsp; </td><td>Desde : <input type="text" name="fechaComprobanteDesde"> Hasta : <input type="text" name="fechaComprobanteHasta"></td></tr>
        </table>
        <input class="inputbutton" type="submit" title="Consultar Mis Retenciones" value="Consultar">
        </form>
        <script>
            // Mismo criterio que el formulario real: según el impuesto, oculta radios.
            function setRetencionPercepcion(frm, value) {
                const r = frm.retencionPercepcion;
                if (["217", "219", "767", "787", ""].includes(value)) { r[2].checked = true; for (const x of r) x.style.visibility = ""; }
                else { r[0].checked = true; r[0].style.visibility = ""; r[1].style.visibility = "hidden"; r[2].style.visibility = "hidden"; }
            }
        </script>`);
    const taxLabel: Record<string, string> = { "216": "216 - SIRE - IVA", "767": "767 - SICORE - RETENCIONES Y PERCEPCIONES - IMPUESTO AL VALOR AGRE" };
    const display = (value: string) => `${value.slice(0, 2)}/${value.slice(2, 4)}/${value.slice(4)}`;
    const legacyResult = (query: Record<string, string>) => {
        const key = `${query.impuesto}:${query.retencionPercepcion}`;
        if (!options.taxExports?.[key]) {
            return legacyChrome(`<p>No se han encontrado datos para esta consulta o los par&aacute;metros ingresados corresponden a retenciones /percepciones con importe en cero</p><input type="button" value="Volver">`);
        }
        const params = new URLSearchParams({ method: "exportTexto", ...query }).toString();
        return legacyChrome(`
            <table><tr><td>CUIT del Retenido&nbsp; :&nbsp; </td><td>${options.activeOverride ?? query.cuitRetenido}</td></tr>
            <tr><td>Impuesto retenido&nbsp; :&nbsp; </td><td>${taxLabel[query.impuesto] ?? query.impuesto}</td></tr>
            <tr><td>Fecha desde de la ret./perc.&nbsp; :&nbsp; </td><td>${display(query.fechaRetencionDesde)}</td></tr>
            <tr><td>Fecha hasta de la ret./perc.&nbsp; :&nbsp; </td><td>${display(query.fechaRetencionHasta)}</td></tr></table>
            <a href="javascript:go('consultaMisRetenciones.do?${params}')">Exportar a Texto</a>
            <script>function go(url) { location.href = url; }</script>`);
    };

    // ---- Portal IVA / IVA Simple ----
    let portalPerson = options.loginCuit;
    let otherDraft = options.portal?.otherDraft ?? null;
    let draftOpened = options.portal?.draftExists ?? false;
    let requested = "";
    let formSeen = false;
    const imported = new Set<string>();
    const filing = options.portal?.filing;
    const uploaded = { ventas: 0, compras: 0, turiva: 0 };
    const portalSpa = () => {
        const person = people.find((p) => p.cuit === portalPerson)!;
        return html(`
        <header>${options.loginName} [CUIT ${dashed(options.loginCuit)}]
            <div>REPRESENTANDO A: <b>${person.name}</b> [CUIT ${dashed(person.cuit)}]</div><a href="#/changeRelation">cambio relación</a></header>
        <main id="app"></main>
        <script>
            const people = ${JSON.stringify(people.map((p) => ({ name: p.name, cuit: dashed(p.cuit) })))};
            function render() {
                const hash = location.hash.split("?")[0];
                const app = document.getElementById("app");
                if (hash === "#/changeRelation") {
                    app.innerHTML = people.map((p, i) => '<div class="panel" title="Representar a..." data-i="' + i + '"><h3>' + p.name + '<small>[CUIT ' + p.cuit + ']</small></h3></div>').join("");
                    app.querySelectorAll(".panel").forEach((el) => el.onclick = () => fetch("relacion?i=" + el.dataset.i).then(() => { location.hash = "#/init"; location.reload(); }));
                } else if (hash === "#/nueva.declaracion.jurada") {
                    app.innerHTML = '<h2>Nueva declaración jurada</h2><select><option></option><option value="202611">11/2026</option><option value="202610">10/2026</option></select>'
                        + '<button type="button" aria-label="Sin texto (iva.btn.home.validar.periodo.alt)" id="validar">Continuar</button><div id="dj"></div>';
                    document.getElementById("validar").onclick = () => {
                        const p = app.querySelector("select").value;
                        ${filing?.declaration?.draft ? `{
                            // Al validar, ARCA reemplaza el selector por la tarjeta del borrador (22/12/2026).
                            app.innerHTML = '<h2>Nueva declaración jurada</h2><div><p>Declaración</p><button id="eliminar">Eliminar</button><button id="seguir">Continuar</button><p>Estado BORRADOR</p><p>Período Fiscal: ' + p.slice(4) + "/" + p.slice(0, 4) + ' - Vence el: 22/12/2026</p></div><button>Volver</button>';
                            document.getElementById("eliminar").onclick = () => fetch("eliminar");
                            const url = "https://siapweb-f2051.afip.gob.ar/f2051/index.html?p=" + p + "#/datosIniciales";
                            document.getElementById("seguir").onclick = () => { ${filing.declaration.draft === "popup" ? "window.open(url)" : "location.href = url"}; };
                            return;
                        }` : ""}
                        document.getElementById("dj").innerHTML = '<h3>Registración y declaración</h3><button type="button" aria-label="Sin texto (iva.btn.home.liva.alt)" id="liva">Ingresar</button>';
                        document.getElementById("liva").onclick = () => { location.href = "https://liva.afip.gob.ar/liva/jsp/mostrarMenu.do?p=" + p; };
                    };
                } else if (hash === "#/anteriores") {
                    app.innerHTML = '<div><h2>Libro IVA</h2><button id="libros">Consultar</button></div><div><h2>Declaración Jurada de IVA</h2><button id="ddjj">Consultar</button></div>';
                    document.getElementById("libros").onclick = () => { location.hash = "#/livas.anteriores"; };
                    document.getElementById("ddjj").onclick = () => { location.hash = "#/declaraciones.anteriores"; };
                } else if (hash === "#/livas.anteriores" || hash === "#/declaraciones.anteriores") {
                    // Relevado el 21 y el 22/12/2026. Sólo íconos; «$» genera el VEP. La fecha de presentación contiene otro período.
                    const books = hash === "#/livas.anteriores";
                    const row = (p, s, date) => '<div class="fila"><span>' + (books ? "F2083" : "2051") + '</span><span>' + p + '</span><span>' + s + '</span><span>' + date + '</span><div><button data-i="acuse"><i class="fa fa-file"></i></button><button data-i="ver"><i class="fa fa-eye"></i></button>'
                        + (books ? "" : '<button data-i="form"><i class="fa fa-file-pdf-o"></i></button>${filing?.declaration?.noVep ? "" : '<button data-i="vep"><i class="fa fa-usd"></i></button>'}') + '<button data-i="rectificar">RECTIFICAR</button></div></div>';
                    app.innerHTML = "<div>" + row("11/2026", "DJ Original", "21/12/2026") + row("10/2026", "DJ 1° rectificativa", "21/11/2026") + row("10/2026", "DJ Original", "20/11/2026") + row("09/2026", "DJ Original", "20/10/2026") + "</div>";
                    app.querySelectorAll(".fila").forEach((fila, k) => fila.querySelectorAll("button").forEach((el) => el.onclick = () => {
                        const n = ["202611", "202601", "202610", "202609"][k], i = el.dataset.i;
                        if (i === "ver" && books) location.href = "https://liva.afip.gob.ar/liva/jsp/verVistaPrevia.do?consulta=" + n;
                        else if (i === "acuse" && !books) window.open("https://seti.afip.gob.ar/setiweb/ticket?p=" + n);
                        else if (i === "form") location.href = "https://siapweb-f2051.afip.gob.ar/f2051/index.html?p=" + n + "#/report.comprobante";
                        else fetch("https://siapweb-f2051.afip.gob.ar/f2051/presentar?" + i);
                    }));
                } else {
                    app.innerHTML = '<h2>Portal IVA</h2><button type="button" aria-label="Sin texto (iva.home.btn.nueva.declaracion.alt)" id="nueva">Ingresar</button>';
                    document.getElementById("nueva").onclick = () => { location.hash = "#/nueva.declaracion.jurada"; };
                }
            }
            // ARCA real (22/12/2026): si el documento se vuelve a cargar, no llega a «Declaraciones juradas presentadas».
            if (location.hash === "#/anteriores") location.replace("#/init");
            ${formSeen ? `// Al volver del formulario, «Iniciando authenticación» termina en el inicio aunque ya se haya pedido otra pantalla.
            document.body.style.display = "none";
            setTimeout(() => { document.body.style.display = ""; history.replaceState(null, "", "#/init"); window.onhashchange = render; render(); }, 700);` : "window.onhashchange = render; render();"}
        </script>`);
    };
    const livaChrome = (body: string) => html(`<header>REPRESENTANDO A: [${dashed(portalPerson)}]</header>${body}`);
    const blockedPage = (draft: string) => livaChrome(`
        <div class="panel-danger"><h3>Error</h3><p>${options.portal?.draftNotice ?? `Tiene un borrador sin presentar, correspondiente a otro período (${draft}). Debe presentar o eliminar el borrador existente antes de comenzar una nueva presentación para otro período.`}</p></div>
        ${options.portal?.resume ? `<button onclick="location.href='menuPresentacion.do'">Continuar borrador</button>` : ""}
        <button type="button" onclick="history.back()">Volver</button>
        <button type="button" aria-label="Descartar el borrador de Libro IVA" id="desc">Descartar borrador</button>
        <div role="dialog" id="dlg" hidden><h4>Descartar Borrador</h4><p>¿Desea descartar el borrador ${options.portal?.confirmPeriod ?? draft} y la información cargada en el mismo?</p>
            <button type="button" onclick="document.getElementById('dlg').hidden = true">Cancelar</button>
            <button type="button" onclick="location.href='borradorEliminado.jsp'">Descartar Borrador</button></div>
        <script>document.getElementById("desc").onclick = () => { document.getElementById("dlg").hidden = false; };</script>`);
    const initialPage = () => livaChrome(`
        <h1>Datos Iniciales</h1><p>Período ${requested.slice(4)}/${requested.slice(0, 4)}</p>
        <style>.oculta { position: absolute; opacity: 0; width: 1px; height: 1px; }</style>
        <input type="radio" class="oculta" name="mov" id="con" checked><label for="con">Con Movimientos</label>
        <input type="radio" class="oculta" name="mov" id="sin"><label for="sin">Sin Movimientos</label>
        ${[["ng", "Operaciones No Gravadas o Exentas"], ["ib", "Importación definitiva de bienes"], ["is", "Importación de servicios"], ["tu", "Incluido en el régimen TurIVA"], ["bu", "Compras de bienes usados o material reciclable"], ["no", "No realizo ninguna actividad anterior"]]
            .map(([id, label]) => `<div><input type="checkbox" class="oculta" id="${id}"><label for="${id}">${label}</label></div>`).join("")}
        <div id="credito" hidden><label>Forma de Cómputo del Crédito Fiscal</label>
            <select id="forma" style="display:none"><option value="1">Con prorrateo por asignación directa</option><option value="2">Con prorrateo global</option><option value="3">Con prorrateo por asignación directa y global</option></select>
            <button type="button">Con prorrateo por asignación directa</button></div>
        <button type="button" id="cont" disabled>Continuar</button>
        <script>
            const boxes = ["ng", "ib", "is", "tu", "bu"].map((id) => document.getElementById(id));
            const none = document.getElementById("no"), cont = document.getElementById("cont");
            function sync() {
                document.getElementById("credito").hidden = !boxes[0].checked;
                cont.disabled = !(none.checked || boxes.some((b) => b.checked));
            }
            boxes.forEach((b) => b.onchange = () => { if (b.checked) none.checked = false; sync(); });
            none.onchange = () => { if (none.checked) boxes.forEach((b) => b.checked = false); sync(); };
            cont.onclick = () => {
                const data = { con: document.getElementById("con").checked, ops: boxes.map((b) => b.checked), none: none.checked, forma: boxes[0].checked ? document.getElementById("forma").selectedOptions[0].text : null };
                fetch("guardarDatosIniciales.do?d=" + encodeURIComponent(JSON.stringify(data))).then(() => { location.href = "menuPresentacion.do"; });
            };
        </script>`);
    const menuPage = () => livaChrome(`
        ${options.portal?.iconsOnly?"":"<h3>Libro Ventas</h3>"}<a href="verVentas.do?t=31"><i class="icono" style="display:inline-block;width:40px;height:40px"></i></a>
        ${options.portal?.iconsOnly?"":"<h3>Libro Compras</h3>"}<a href="verCompras.do?t=21"><i class="icono" style="display:inline-block;width:40px;height:40px"></i></a>`);
    const bookPage = (book: "ventas" | "compras", turiva = false) => {
        const section = turiva ? "turiva" : book;
        const total = filing ? turiva ? uploaded.turiva : uploaded[book] + (filing.extra?.[book] ?? 0) : imported.has(section) ? options.portal?.found?.[section] ?? 0 : 0;
        const month = requested.slice(4), year = requested.slice(0, 4);
        const last = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
        return livaChrome(`
        <h1>Libro ${book === "ventas" ? "Ventas" : "Compras"} | ${month}/${year}</h1>
        ${options.portal?.noTurivaTab ? `<a href="otra.do">${options.portal.noTurivaTab === true ? "Otra" : options.portal.noTurivaTab}</a>` : book === "ventas" ? '<a href="verVentas.do?t=32">Ventas por TurIVA</a>' : '<a href="verCompras.do?t=22">TurIVA</a><a href="verComprasCreditoFiscalComputableGlobal.do">CF Computable Global</a>'}
        <div class="dropdown"><button type="button" id="imp">Importar</button>
            <ul id="menu" hidden><li><a href="#" id="arca">${turiva && options.portal?.noTurivaImport ? "Historial de importaciones..." : "Importar desde ARCA..."}</a></li><li><a href="#" id="archivos">Importar Archivos...</a></li></ul></div><p>${filing?.state ?? "Original - Borrador"}</p>
        <button type="button" class="btn btn-default" id="csv">CSV</button>
        <div class="dataTables_info">${total ? `Mostrando registros 1 al ${Math.min(total, 5)} de un total de ${total}` : "Mostrando 0 registros de un total de 0"}</div>
        <div role="dialog" id="dlg" hidden><h4>Importar desde ARCA</h4><ul><li>Fecha del Comprobante: <b>01/${month}/${year}</b> a <b>${last}/${month}/${year}</b></li></ul>
            <select id="keep" style="display:none"><option value="1">Conservar el comprobante previamente incluído</option><option value="2">Reemplazar el comprobante previamente incluído por el que se está importando</option></select>
            <button type="button" onclick="document.getElementById('dlg').hidden = true">Cancelar</button><button type="button" id="go">Importar</button></div>
        <div role="dialog" id="hist" hidden><h4>Historial de Importaciones</h4><p id="estado"></p>
            <button type="button" id="act">Actualizar</button><button type="button" onclick="document.getElementById('hist').hidden = true">Cerrar</button></div>
        <a href="${book === "ventas" ? "verCompras.do?t=21" : "menuAjustes.jsp"}">${book === "ventas" ? "Continuar al Libro Compras" : "Continuar a Ajustes"}</a>
        <div role="dialog" id="up" hidden><h4>Importar Archivos</h4><input type="file" id="f1"><input type="file" id="f2">
            <select id="upkeep" style="display:none"><option>Conservar el comprobante previamente incluído</option><option>Reemplazar el comprobante previamente incluído por el que se está importando</option></select>
            <select id="upcur" style="display:none"><option>Los importes están expresados en la moneda original del comprobante</option><option>Los Importes están expresados en Pesos Argentinos</option></select>
            <button type="button" id="upgo">Importar</button></div>
        <p id="toast" hidden>Archivos enviados</p>
        <div role="dialog" id="uphist" hidden><h4>Historial de Importaciones</h4><table><tbody><tr id="nueva"></tr><tr><td>15/12/2026</td><td>Importación desde ARCA</td><td>Procesada</td></tr></tbody></table>
            <button type="button" id="upact">Actualizar</button></div>
        <script>
            document.getElementById("archivos").onclick = (e) => { e.preventDefault(); document.getElementById("up").hidden = false; };
            document.getElementById("upgo").onclick = async () => {
                const files = [...document.querySelectorAll("#up input")].flatMap((i) => [...i.files]);
                const lines = (await files[0].text()).split("\\r\\n").filter(Boolean).length;
                const text = (id) => document.getElementById(id).selectedOptions[0].text;
                await fetch("subir.do?d=" + encodeURIComponent(JSON.stringify({ screen: "${turiva ? "turiva" : book}", files: files.map((f) => f.name), keep: text("upkeep"), currency: text("upcur"), lines })));
                document.getElementById("up").hidden = true;
                document.getElementById("toast").hidden = false;
                document.getElementById("nueva").innerHTML = "<td>21/12/2026</td><td>Importación de Archivo</td><td>Procesando</td>";
                document.getElementById("uphist").hidden = false;
            };
            document.getElementById("upact").onclick = () => { document.getElementById("nueva").lastChild.textContent = "${filing?.reject === "book" ? "Rechazada" : filing?.reject === "slow" ? "Procesando V_30222222223.txt" : "Procesada"}"; };
            let polls = 0;
            document.getElementById("imp").onclick = () => { document.getElementById("menu").hidden = false; };
            document.getElementById("arca").onclick = (e) => { e.preventDefault(); document.getElementById("menu").hidden = true; document.getElementById("dlg").hidden = false; };
            document.getElementById("go").onclick = () => {
                const keep = document.getElementById("keep").selectedOptions[0].text;
                fetch("importar.do?book=${section}&keep=" + encodeURIComponent(keep) + "&from=01/${month}/${year}&to=${last}/${month}/${year}").then(() => {
                    document.getElementById("dlg").hidden = true;
                    document.getElementById("estado").textContent = "Importación desde ARCA En proceso";
                    document.getElementById("hist").hidden = false;
                });
            };
            document.getElementById("act").onclick = () => {
                if (++polls >= 1) document.getElementById("estado").textContent = "Importación desde ARCA Procesada Comprobantes Electrónicos encontrados: ${options.portal?.found?.[section] ?? 0} Agregados: ${options.portal?.found?.[section] ?? 0}";
            };
            document.getElementById("csv").onclick = () => { location.href = "exportar.do?book=${section}"; };
        </script>`);
    };

    const prorationPage = () => livaChrome(`${["con Asignación Directa", "determinado por Prorrateo", "Global", "No", "a Restituir"].map((l) =>
            `<div class="form-group"><label>Importe Crédito Fiscal ${l === "No" ? "No Computable Global" : `Computable ${l}`}</label><div><input${l === "Global" ? " readonly" : ""}></div></div>`).join("")}
        <a href="verCompras.do?t=21">Libro Compras</a><button type="button" id="g">Guardar</button>
        <script>
            document.getElementById("g").onclick = (e) => {
                const inputs = [...document.querySelectorAll("input")];
                fetch("prorratear.do?d=" + encodeURIComponent(JSON.stringify(inputs.map((i) => i.value)))).then(() => { inputs[2].value = "${filing?.computableGlobal ?? ""}"; e.target.textContent = "Guardado"; });
            };
        </script>`);
    const adjustMenu = () => livaChrome(`<a href="verAjustesCredito.do">Ajustes al Crédito Fiscal</a><a href="#">Ajustes al Débito Fiscal</a><a href="menuInfoAdicional.jsp">Apertura de otros
        conceptos</a><a href="menuPresentacion.do">Volver al libro</a>`);
    const adjustPage = () => livaChrome(`<h1>Ajustes al Crédito Fiscal</h1><h4 id="acc">Crédito Fiscal por Contribuciones a la Seguridad Social</h4>
        <table id="t" hidden>${["Anexo I Ley 27.541", "Art. 91 Ley 27.467"].map((l) => `<tr><td>Crédito Fiscal por Contribuciones a la Seguridad Social - ${l}</td><td><input></td><td><input></td></tr>`).join("")}</table>
        <a href="menuAjustes.jsp">Volver</a><button type="button" id="g">Guardar</button>
        <script>
            document.getElementById("acc").onclick = () => { document.getElementById("t").hidden = false; };
            document.getElementById("g").onclick = (e) => fetch("ajustar.do?d=" + encodeURIComponent(JSON.stringify([...document.querySelectorAll("tr")].map((r) => [...r.querySelectorAll("input")].map((i) => i.value))))).then(() => { e.target.textContent = "Guardado"; });
        </script>`);
    const openings = [["verInfoAdicionalCreditoFiscal.do", "Continuar a Op. Rest. Créd. Fiscal"], ["verInfoAdicionalRestCreditoFiscal.do", "Continuar a Op. Déb. Fiscal"],
        ["verInfoAdicionalDebitoFiscal.do", "Continuar a Op. Rest. Déb. Fiscal"], ["verInfoAdicionalRestDebitoFiscal.do", "Continuar a Vista Previa"]];
    let openingSeen = 0;
    const openingPage = (index: number) => livaChrome(`<button type="button" id="csv">Importar CSV...</button>
        <div role="dialog" id="dlg" hidden><h4>Importar CSV</h4><input type="file" id="f"><button type="button" id="go">Importar</button></div><p id="msg"></p>
        <div class="modal" id="bad" hidden><h4>Archivo inválido</h4><button type="button">×</button><pre>Fila 2 - Campo 6: Débito fiscal facturado inválido</pre><button type="button">ACEPTAR</button></div>
        ${index === 2 && filing?.openingTotals ? `<table><tr><th>Totales Ingresados</th><th>Alícuota IVA</th></tr><tr><td>Consumidores Finales 10,5 %</td><td>${filing.openingTotals.stale && !openingSeen++ ? "0,00" : filing.openingTotals.own}</td></tr>
            <tr><th>Totales de Comprobantes</th></tr><tr><td>Consumidores Finales 10,5 %</td><td>${filing.openingTotals.books}</td></tr></table>` : ""}
        <button type="button" id="g">Guardar</button><a href="${openings[index + 1]?.[0] ?? "verVistaPrevia.do"}">${openings[index][1]}</a>
        <script>
            document.getElementById("csv").onclick = () => { document.getElementById("dlg").hidden = false; };
            document.getElementById("go").onclick = () => fetch("subir.do?d=" + encodeURIComponent(JSON.stringify({ screen: "${openings[index][0]}", files: [document.getElementById("f").files[0].name] }))).then(() => {
                document.getElementById("dlg").hidden = true;
                ${filing?.reject === "csv" ? 'document.getElementById("bad").hidden = false;' : 'document.getElementById("msg").textContent = "Datos importados correctamente";'}
            });
            document.getElementById("g").onclick = (e) => { e.target.textContent = "Guardado"; };
        </script>`);
    const previewPage = () => livaChrome(`<h1>Vista Previa | ${requested.slice(4)}/${requested.slice(0, 4)}</h1><p>Original - Borrador</p>
        <table><tr><td>Total del Débito Fiscal</td><td>${filing?.debit}</td></tr><tr><td>Total del Crédito Fiscal</td><td>${filing?.credit}</td></tr></table>
        <button type="button" id="fin">Finalizar registración y continuar</button>
        <script>document.getElementById("fin").onclick = (e) => fetch("presentar.do").then(() => { ${filing?.submit === "stuck" ? "" : `e.target.textContent = "Registración realizada";
            setTimeout(() => { location.href = "https://siapweb-f2051.afip.gob.ar/f2051/index.html#/datosIniciales"; }, 300);`} });</script>`);
    // Declaración jurada F.2051 (observada el 21/12/2026): aplicación de una página; muestra ceros mientras consulta.
    const declarationSpa = () => {
        const d = filing?.declaration ?? {};
        return html(`<header>${options.represented.find((p) => p.cuit === portalPerson)?.name ?? options.loginName} [CUIT ${dashed(portalPerson)}]</header><nav id="crumb"></nav><main id="app"></main>
        <script>
            let perceptions = "${d.perceptions ?? "0,00"}", busy = 0, old = null, free = "${d.freeBalance ?? "0,00"}", file = "";
            const head = (t) => "<h1>" + t + " | ${requested.slice(4)}/${requested.slice(0, 4)}</h1><span>${d.state ?? "Original - Borrador"}</span>";
            const app = document.getElementById("app"), go = (h) => { location.hash = "#/" + h; }, log = (x) => fetch("registro?d=" + encodeURIComponent(x));
            const side = '<ul><li><span onclick="go(\\'retencion\\')">Retenciones</span></li><li><span onclick="go(\\'impositivas\\')">Percepciones impositivas</span></li><li><span onclick="go(\\'aduana\\')">Percepciones aduaneras</span></li></ul>';
            const back = '<button onclick="go(\\'declaracion.container\\')">Volver</button>';
            function render() {
                const at = location.hash.slice(2);
                if (at === "datosIniciales") app.innerHTML = head("Declaración jurada de IVA") + '<button onclick="go(\\'declaracion.container\\')">Continuar</button>';
                else if (at === "declaracion.container") app.innerHTML = head("Declaración jurada de IVA") + [["Débito y crédito fiscal", ""], ["Retenciones y percepciones", "${d.hang ? "declaracion.container" : "retencion"}"], ["Administración de saldos", "saldoLibrePerAnt"], ["Determinación del impuesto", "determinacionImpuesto"]]
                    .map(([l, h]) => '<div class="card" onclick="go(\\'' + h + '\\')"><p>' + l + "</p></div>").join("") + '<button onclick="go(\\'vistaPrevia\\')">Continuar</button>';
                else if (at === "retencion") { old = null; app.innerHTML = side + head("Retenciones") + "<p>No tenés retenciones registradas</p>" + back; }
                else if (at === "impositivas" && busy > 0) { busy--; app.innerHTML = side + head("Percepciones impositivas") + "<p>Este proceso puede demorar unos minutos. Ingresá nuevamente más tarde.</p>" + back + "<p>Total neto de percepciones $ 0,00</p>" + back; }
                else if (at === "impositivas") {
                    app.innerHTML = side + head("Percepciones impositivas") + '<button id="csv">Importar CSV</button>' + ((old ?? perceptions) === "0,00" ? "<p>No tenés percepciones cargadas</p><p>Podés importar las percepciones desde un archivo csv o cargarlas manualmente.</p>" : '<p>Total neto de percepciones <b id="t">$ 0,00</b></p>') + back
                        + '<div role="dialog" id="dlg" hidden><h2>Importación de archivo</h2>${d.attach === "late" ? '<label id="adj"><span>Adjuntar</span></label>' : '<input type="file" id="f" style="display:none"><span id="adj">Adjuntar</span>'}<p id="n"></p><p>Al importar se eliminarán la totalidad de las percepciones.</p><a>Cancelar</a><a id="imp">Importar</a></div>';
                    setTimeout(() => { const t = document.getElementById("t"); if (t) t.textContent = "$ " + (old ?? perceptions); }, 200);
                    const $ = (i) => document.getElementById(i);
                    $("csv").onclick = () => { $("dlg").hidden = false; };
                    const took = (e) => { file = e.target.files[0].name; $("n").textContent = file; };
                    if ($("f")) $("f").onchange = took;
                    $("adj").onclick = () => { const f = $("f") || Object.assign(document.createElement("input"), { type: "file", onchange: took }); f.click(); };
                    $("imp").onclick = () => { log("csv:" + file); ${d.stale ? "old = perceptions;" : ""} perceptions = "${d.imported ?? "0,00"}"; busy = ${d.stale ? 0 : 2}; render(); };
                } else if (at === "saldoLibrePerAnt") {
                    app.innerHTML = head("Utilización del saldo de libre disponibilidad del período anterior") + '<label>Saldo a favor del período anterior $ <input id="s"></label><p id="e"></p><button onclick="go(\\'declaracion.container\\')">Cancelar</button><button id="ok">Aceptar</button>';
                    const s = document.getElementById("s"); s.value = free;
                    s.oninput = () => { document.getElementById("e").textContent = ${JSON.stringify(d.freeLimit ?? null)} && "El saldo a favor ingresado supera los $ ${d.freeLimit} que informaste en la declaración jurada del período anterior."; };
                    // Como ARCA: sin cambios, «Aceptar» no hace nada.
                    document.getElementById("ok").onclick = () => { if (s.value === free) return; free = s.value; log("saldo:" + free); ${d.freeStays ? "" : 'go("declaracion.container");'} };
                } else if (at === "determinacionImpuesto") {
                    const rows = ${JSON.stringify(d.rows ?? [])};
                    app.innerHTML = head("Determinación del impuesto") + "<table>" + rows.map(([l, v]) => "<tr><td>" + l + "</td><td>$ " + v + "</td></tr>").join("") + "</table>" + back;
                } else if (at === "vistaPrevia") {
                    const rows = ${JSON.stringify(d.previewRows ?? d.rows ?? [])};
                    app.innerHTML = head("Vista Previa") + "<table>" + rows.map(([l, v]) => "<tr><td>" + l.replace("Total retenciones y percepciones en el período", "Total de retenciones, percepciones y pagos a cuenta neto de restituciones") + "</td><td>$ " + v + "</td></tr>").join("") + '</table><button id="p">Presentar</button>'
                        + '<div role="dialog" id="dlg" hidden><h2>Presentar declaración jurada</h2><span>Cancelar</span><span id="ok">Aceptar</span></div>';
                    document.getElementById("p").onclick = () => { document.getElementById("dlg").hidden = false; };
                    document.getElementById("ok").onclick = () => fetch("presentar").then(() => { ${d.present === "stuck" ? "" : 'go("resultado");'} });
                } else if (at === "resultado") {
                    app.innerHTML = "<h1>Listo, la declaración jurada se presentó con éxito</h1><button id=v>Generar VEP</button><button id=a>Descargar acuse</button><button id=f>Descargar formulario</button>";
                    document.getElementById("a").onclick = () => window.open("https://seti.afip.gob.ar/setiweb/ticket?p=${requested}");
                    document.getElementById("f").onclick = () => go("report.comprobante");
                    document.getElementById("v").onclick = () => fetch("presentar?vep");
                } else if (at === "report.comprobante") {
                    app.innerHTML = "<p>Original - Presentada</p><p>CUIT ${dashed(portalPerson)}</p><p>Período ${requested}</p><p>Nro. de Transacción 900000002</p>";
                }
            }
            window.onhashchange = render; render();
        </script>`);
    };

    async function handle(route: Route) {
        const request = route.request();
        const url = new URL(request.url());
        const page = (body: string, contentType = "text/html; charset=utf-8") => route.fulfill({ status: 200, contentType, body });
        if (url.hostname === "auth.afip.gob.ar") return page(loginPage());
        if (url.hostname === "portalcf.cloud.afip.gob.ar") return page(portalPage());
        if (url.hostname === "siapweb.cloud.afip.gob.ar" && url.pathname.startsWith("/iva/")) {
            if (url.pathname.endsWith("/relacion")) {
                portalPerson = people[Number(url.searchParams.get("i"))]?.cuit ?? options.loginCuit;
                return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            return page(portalSpa());
        }
        if (url.hostname === "liva.afip.gob.ar") {
            const name = url.pathname.split("/").pop();
            if (name === "mostrarMenu.do") {
                requested = url.searchParams.get("p") ?? requested;
                const asked = `${requested.slice(4)}/${requested.slice(0, 4)}`;
                if (otherDraft && (otherDraft !== asked || options.portal?.resume)) return page(blockedPage(otherDraft));
                if (options.portal?.stuck) return page(html("<p>Cargando...</p>"));
                if (draftOpened) return page(menuPage());
                // ARCA lleva a los datos iniciales cuando el borrador es nuevo.
                return page(html(`<script>location.replace("verDatosInicialesPresentacion.do")</script>`));
            }
            if (name === "verDatosInicialesPresentacion.do") return page(initialPage());
            if (name === "borradorEliminado.jsp") {
                if (otherDraft) log.discardedDrafts.push(otherDraft);
                otherDraft = null;
                return page(livaChrome(`<p>Listo, tu borrador fue eliminado</p><button type="submit" onclick="location.href='https://siapweb.cloud.afip.gob.ar/iva/#/init'">Continuar</button>`));
            }
            if (name === "guardarDatosIniciales.do") {
                log.initialData.push(JSON.parse(url.searchParams.get("d") ?? "{}"));
                draftOpened = true;
                return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            if (name === "menuPresentacion.do") return page(menuPage());
            if (name === "verVentas.do") {
                const turiva = url.searchParams.get("t") === "32";
                // Demora real de ARCA: la pestaña general sigue a la vista mientras carga la otra.
                if (turiva) await new Promise((resolve) => setTimeout(resolve, 800));
                return page(bookPage("ventas", turiva));
            }
            if (name === "verComprasCreditoFiscalComputableGlobal.do") return page(prorationPage());
            if (name === "prorratear.do") {
                log.proration.push(JSON.parse(url.searchParams.get("d")!));
                return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            if (name === "verCompras.do") return page(bookPage("compras", url.searchParams.get("t") === "22"));
            if (name === "subir.do") {
                const { lines, ...upload } = JSON.parse(url.searchParams.get("d")!);
                log.uploads.push(upload);
                if (upload.screen in uploaded) uploaded[upload.screen as keyof typeof uploaded] = lines;
                return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            if (name === "ajustar.do") {
                log.adjustments.push(...JSON.parse(url.searchParams.get("d")!));
                return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            if (name === "presentar.do") {
                log.filed.push(requested);
                return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            if (name === "menuAjustes.jsp") return page(adjustMenu());
            if (name === "verAjustesCredito.do") return page(adjustPage());
            if (name === "menuInfoAdicional.jsp") return page(livaChrome(`<a href="verInfoAdicionalProgreso.do">Editar</a><a href="#">Editar</a>`));
            if (name === "verInfoAdicionalProgreso.do") return page(html(`<p>Calculando Totales y Subtotales...</p><script>setTimeout(() => location.replace("${openings[0][0]}"), 200)</script>`));
            const opening = openings.findIndex(([path]) => path === name);
            if (opening >= 0) return page(openingPage(opening));
            const filed = url.searchParams.get("consulta");
            if (name === "verVistaPrevia.do" && filed) return page(livaChrome(`<h1>Vista Previa | ${filed.slice(4)}/${filed.slice(0, 4)}</h1><p>Presentación enviada</p><a href="acuse.do">Acuse</a><a href="formulario.do">Presentación</a>`));
            if (name === "acuse.do" || name === "formulario.do") return route.fulfill({
                status: 200, contentType: "application/pdf", body: "%PDF-1.4 acuse sintético",
                headers: { "Content-Disposition": `attachment; filename="${name === "acuse.do" ? "acuse_presentacion_libro_iva" : "formulario_2083_300"}_${portalPerson}_1_900000003.pdf"` },
            });
            if (name === "verVistaPrevia.do") return page(previewPage());
            if (name === "importar.do") {
                const book = url.searchParams.get("book")!;
                imported.add(book);
                log.portalImports.push({ book, keep: url.searchParams.get("keep")!, from: url.searchParams.get("from")!, to: url.searchParams.get("to")! });
                return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            if (name === "exportar.do") {
                const book = url.searchParams.get("book") as "ventas" | "compras";
                log.portalExports.push(book);
                return route.fulfill({
                    status: 200, contentType: "text/csv", body: Buffer.from(options.portal?.books?.[book] ?? new Uint8Array()),
                    headers: { "Content-Disposition": `attachment; filename="${book}.csv"` },
                });
            }
        }
        if (url.hostname === "siapweb-f2051.afip.gob.ar") {
            formSeen = true;
            requested = url.searchParams.get("p") ?? requested;
            if (url.pathname.endsWith("/registro")) log.declaration.push(url.searchParams.get("d")!);
            else if (url.pathname.endsWith("/presentar")) log.presented.push(requested);
            else return page(declarationSpa());
            return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
        }
        if (url.hostname === "mirequa-web.arca.gob.ar") {
            if (options.modernTaxExport) {
                if (url.pathname === "/archivo") {
                    return route.fulfill({ status: 200, contentType: "text/plain", body: Buffer.from(options.taxExports?.["767:Percepcion"] ?? []),
                        headers: { "Content-Disposition": 'attachment; filename="percepciones.txt"' } });
                }
                return page(html(`<button role="combobox" aria-label="Impuesto *">Impuesto</button>
                    <div role="group" aria-label="Impositivas"><button role="option">216 - IVA</button><button role="option">767 - SICORE</button></div>
                    <label><input type="radio" name="kind">Percepción</label><label><input type="radio" name="kind">Retención</label><input placeholder="dd/mm/aaaa"><input placeholder="dd/mm/aaaa">
                    <button onclick="const d=document.querySelectorAll('input[placeholder]')[1].value;if(d.slice(4)+d.slice(2,4)+d.slice(0,2)<='${options.modernTaxLastDay ?? "99991231"}')result.hidden=false">Consultar</button><section id="result" hidden>
                    <p>Resultados de la consulta</p>${options.modernTaxLastDay ? '<h2>No hay resultados para tu consulta</h2><button onclick="result.hidden=true">Volver a Consultar</button>' : ""}<button onclick="${options.modernTaxExport === "direct"
                        ? "location.href='/archivo'" : "setTimeout(()=>menu.hidden=false,250)"}">Exportar</button>
                    <button id="menu" hidden onclick="location.href='/archivo'">Exportar para Aplicativo</button></section>`));
            }
            return page(html(`<h1>Mis retenciones</h1><div role="alert">Podés acceder a la versión anterior del servicio haciendo
                <button type="button" onclick="location.href='https://seti.afip.gob.ar/misret/consultaMisRetenciones.do?method=getForm'">click aquí</button></div>`));
        }
        if (url.hostname === "fes.afip.gob.ar") {
            const name = url.pathname.split("/").pop();
            if (name === "index.do") return page(chooserPage());
            if (name === "setearContribuyente.do") {
                voucherPerson = people[Number(url.searchParams.get("idContribuyente"))]?.cuit ?? options.loginCuit;
                return page(voucherMenu());
            }
            if (name === "comprobantesEmitidos.do") return page(voucherQuery("emitidos"));
            if (name === "comprobantesRecibidos.do") return page(voucherQuery("recibidos"));
            if (name === "consulta.do") {
                log.voucherQueries.push({ kind: url.searchParams.get("kind")!, range: url.searchParams.get("range")!, cuit: voucherPerson });
                return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            if (name === "exportar.do") {
                const file = options.vouchers?.[url.searchParams.get("kind") as "emitidos" | "recibidos"];
                return route.fulfill({
                    status: 200, contentType: "application/zip", body: Buffer.from(file ?? new Uint8Array()),
                    headers: { "Content-Disposition": `attachment; filename="comprobantes_consulta_csv_${url.searchParams.get("kind")}.zip"` },
                });
            }
        }
        if (url.hostname === "seti.afip.gob.ar" && url.pathname === "/setiweb/ticket")
            return page(html(`<p>Formulario: 2051</p><p>CUIT: ${dashed(filing?.declaration?.receiptCuit ?? portalPerson)}</p><p>Período: ${url.searchParams.get("p")!.slice(0, 4)}-${url.searchParams.get("p")!.slice(4)}</p><p>Nro. de Transacción: 900000001</p>`));
        if (url.hostname === "seti.afip.gob.ar" && url.pathname === "/misret/consultaMisRetenciones.do") {
            if (options.legacySessionExpired) return page(legacyChrome("<p>Usted no se encuentra logueado</p>"), "text/html; charset=windows-1252");
            const method = url.searchParams.get("method");
            if (request.method() === "POST") {
                const query = Object.fromEntries(new URLSearchParams(request.postData() ?? ""));
                log.taxQueries.push(query);
                return route.fulfill({ status: 200, contentType: "text/html; charset=windows-1252", body: Buffer.from(legacyResult(query), "latin1") });
            }
            if (method === "exportTexto") {
                const query = Object.fromEntries(url.searchParams);
                log.taxExports.push(query);
                const body = Buffer.from(options.taxExports?.[`${query.impuesto}:${query.retencionPercepcion}`] ?? new Uint8Array());
                return route.fulfill({
                    status: 200, contentType: "text/plain; charset=windows-1252", body,
                    headers: options.taxExportMode === "download" ? { "Content-Disposition": `attachment; filename="consultaMisRetenciones.txt"` } : {},
                });
            }
            return route.fulfill({ status: 200, contentType: "text/html; charset=windows-1252", body: Buffer.from(legacyForm(), "latin1") });
        }
        return route.fulfill({ status: 404, contentType: "text/plain", body: "sin simular" });
    }

    return { log, install: (context: BrowserContext) => context.route("**/*", handle) };
}

/** Exportación sintética de «Exportar a Texto»: tabulada, con relleno y en windows-1252. */
export function syntheticTaxText(rows: Array<{ agent: string; tax: string; regime: string; date: string; certificate: string; operation: string; amount: string; number: string }>): Uint8Array {
    const header = ["CUIT Agente Ret./Perc.", "Denominación o Razón Social".padEnd(60), "Impuesto", "Descripción Impuesto".padEnd(60), "Rgimen",
        "Descripción Régimen".padEnd(60), "Fec. Ret./Perc.", "Nro. Certificado", "Desc. Operación", "Imp. Ret./Perc.", "Nro. Comprobante",
        "Fec. Comprobante", "Desc. Comprobante".padEnd(40), "Fec. Registración DJ Ag.Ret.", ""].join("\t");
    const lines = rows.map((r) => [r.agent.padEnd(22), "AGENTE SINTETICO SA".padEnd(60), r.tax.padStart(8), "IMPUESTO DE PRUEBA".padEnd(60), r.regime.padStart(7),
        "REGIMEN DE PRUEBA".padEnd(60), r.date.padStart(15), r.certificate.padStart(25), r.operation.padEnd(15), r.amount.padStart(15), r.number.padStart(16),
        r.date.padStart(16), "FACTURA".padEnd(40), "06/11/2026".padStart(28), ""].join("\t"));
    return Buffer.from([header, ...lines].join("\n") + "\n", "latin1");
}

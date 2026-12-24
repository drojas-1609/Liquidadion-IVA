import "server-only";
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont } from "pdf-lib";
import { VAT_CONDITIONS } from "../arca/catalogs";
import type { ArcaEnvironment } from "../arca-padron/padron";
import { D } from "../decimal";
import { money } from "../exports/pdf-table";
import type { Authorization } from "./emit";
import { qrMatrix, qrUrl } from "./qr";
import { amountInWords } from "./words";
import { DOC_TYPE_SIN_IDENTIFICAR, FCE_DAYS, type Currency, type Voucher } from "./voucher";

/** Datos del emisor que ARCA no recibe con el pedido de CAE, pero van en el comprobante (RG 1415/2003, Anexo II). */
export interface IssuerPrint { name: string; address: string; grossIncome: string; activityStart: string;
    /** JPG en base64. No se copia en cada comprobante: se imprime el logo vigente. */
    logo?: string | null }

const KIND = { FACTURA: "FACTURA", DEBITO: "NOTA DE DÉBITO", CREDITO: "NOTA DE CRÉDITO" } as const;
const KIND_FCE = { FACTURA: "FACTURA DE CRÉDITO", DEBITO: "NOTA DE DÉBITO", CREDITO: "NOTA DE CRÉDITO" } as const;
const SYMBOL: Record<Currency, string> = { PES: "$", DOL: "USD", "060": "EUR" };
/** RG 1415/2003, art. 15, según la RG 5003/2021. */
const LEGEND_MONOTRIBUTO = "El crédito fiscal discriminado en el presente comprobante, sólo podrá ser computado a efectos del Régimen de Sostenimiento e Inclusión Fiscal para Pequeños Contribuyentes de la Ley Nº 27.618";
/** Ley 27.440, art. 5 inc. i). */
const LEGEND_FCE = `Esta factura se considerará aceptada si, al vencimiento del plazo de ${FCE_DAYS.text} días corridos desde su recepción en el domicilio fiscal electrónico del comprador o locatario, no se hubiera registrado su rechazo total o su aceptación. Si, al vencimiento del citado plazo, no se hubiera registrado la cancelación, se considerará que constituye título ejecutivo, en los términos del artículo 523 del Código Procesal Civil y Comercial de la Nación y concordantes. Su aceptación, expresa o tácita, implicará la plena conformidad para la transferencia de la información contenida en el documento desde el Registro de Facturas de Crédito Electrónicas MiPyMEs a terceros, en caso de que el vendedor o locador optase por su cesión, transmisión o negociación.`;
const TRANSFER = { SCA: "Transferencia al sistema de circulación abierta", ADC: "Agente de depósito colectivo" } as const;
const dmy = (iso: string) => iso.split("-").reverse().join("/");
const cuitText = (s: string) => s.replace(/^(\d{2})(\d{8})(\d)$/, "$1-$2-$3");
const number = (point: number, n: number) => `${String(point).padStart(5, "0")}-${String(n).padStart(8, "0")}`;
const plain = (d: ReturnType<typeof D>) => d.toFixed().replace(".", ",");

function wrap(font: PDFFont, text: string, size: number, width: number): string[] {
    const out: string[] = [];
    for (const paragraph of text.split(/\r?\n/)) {
        let line = "";
        for (const word of paragraph.split(/\s+/)) {
            let next = line ? `${line} ${word}` : word;
            if (line && font.widthOfTextAtSize(next, size) > width) { out.push(line); next = word; }
            while (font.widthOfTextAtSize(next, size) > width) {
                let cut = next.length - 1;
                while (cut > 1 && font.widthOfTextAtSize(next.slice(0, cut), size) > width) cut--;
                out.push(next.slice(0, cut)); next = next.slice(cut);
            }
            line = next;
        }
        out.push(line);
    }
    return out;
}

/** Si el CAE es del ambiente de homologación, cada hoja dice que es una prueba. */
export async function renderVoucherPdf(v: Voucher, auth: Authorization, issuer: IssuerPrint, environment: ArcaEnvironment): Promise<Uint8Array> {
    const test = environment !== "produccion";
    const doc = await PDFDocument.create();
    doc.setTitle(`${KIND[v.kind]} ${v.letter} ${number(v.point, auth.number)}`);
    doc.setCreator("Dero Company Gestión");
    const regular = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
    // Un logo ilegible no puede impedir la factura.
    const logo = issuer.logo ? await doc.embedJpg(issuer.logo).catch(() => null) : null;
    const known = new Set(regular.getCharacterSet());
    const clean = (s: string) => Array.from(s.normalize("NFC"), (c) => (known.has(c.codePointAt(0)!) || c === "\n" ? c : c === "\t" ? " " : "?")).join("");
    const W = 595, L = 36, R = W - 36, FLOOR = 60, symbol = SYMBOL[v.currency];
    let page = doc.addPage([W, 842]), y = 0;
    const put = (s: string, x: number, yy: number, size = 9, font = regular) => page.drawText(clean(s), { x, y: yy, size, font });
    const right = (s: string, x: number, yy: number, size = 9, font = regular) => put(s, x - font.widthOfTextAtSize(clean(s), size), yy, size, font);
    const rule = (yy: number) => page.drawLine({ start: { x: L, y: yy }, end: { x: R, y: yy }, thickness: 0.6 });
    const block = (s: string, x: number, yy: number, width: number, size = 9, font = regular) => { for (const l of wrap(font, clean(s), size, width)) { put(l, x, yy, size, font); yy -= size + 3; } return yy; };
    const withVat = v.vat.length > 0 || !v.totals.exempt.isZero() || !v.totals.untaxed.isZero();
    const discriminates = v.letter === "A";
    const cols = { qty: 350, price: 430, rate: 478 };

    const header = () => {
        if (test) page.drawText("PRUEBA - SIN VALIDEZ FISCAL", { x: 90, y: 220, size: 34, font: bold, rotate: degrees(50), color: rgb(0.88, 0.88, 0.88) });
        put("ORIGINAL", W / 2 - 22, 812, 9, bold);
        page.drawRectangle({ x: W / 2 - 18, y: 762, width: 36, height: 42, borderWidth: 1, borderColor: rgb(0, 0, 0) });
        put(v.letter, W / 2 - bold.widthOfTextAtSize(v.letter, 26) / 2, 776, 26, bold);
        put(`Cód. ${String(v.code).padStart(3, "0")}`, W / 2 - 15, 765, 7);
        let top = 792;
        if (logo) { const { width, height } = logo.scaleToFit(170, 48); page.drawImage(logo, { x: L, y: 818 - height, width, height }); top = 818 - height - 24; }
        let ly = block(issuer.name, L, top, 215, 13, bold) - 2;
        ly = block(issuer.address, L, ly, 215);
        ly = block(`Condición frente al IVA: ${v.issuer.condition}`, L, ly, 215);
        const x = W / 2 + 40;
        put(v.fce ? KIND_FCE[v.kind] : KIND[v.kind], x, v.fce ? 806 : 792, 14, bold);
        if (v.fce) put("ELECTRÓNICA MiPyMEs (FCE)", x, 791, 12, bold);
        put(`N.º ${number(v.point, auth.number)}`, x, 775, 11, bold);
        put(`Fecha: ${dmy(v.date)}`, x, 758);
        put(`CUIT: ${cuitText(v.issuer.cuit)}`, x, 745);
        put(`Ingresos Brutos: ${issuer.grossIncome}`, x, 732);
        put(`Inicio de actividades: ${dmy(issuer.activityStart)}`, x, 719);
        y = Math.min(ly, 711);
        rule(y); y -= 14;
    };
    const tableHead = () => {
        put("Descripción", L, y, 8, bold); right("Cantidad", cols.qty, y, 8, bold); right(discriminates ? "Precio sin IVA" : "Precio", cols.price, y, 8, bold);
        if (withVat) right("IVA", cols.rate, y, 8, bold);
        right("Importe", R, y, 8, bold); rule(y - 4); y -= 17;
    };
    const room = (height: number, table = false) => { if (y - height >= FLOOR) return; page = doc.addPage([W, 842]); header(); if (table) tableHead(); };

    header();
    const r = v.receiver;
    const id = v.letter === "E" ? `Identificación fiscal: ${r.taxId}` : r.docType === DOC_TYPE_SIN_IDENTIFICAR ? "" : `${r.docType === 80 ? "CUIT" : "DNI"}: ${r.docType === 80 ? cuitText(r.doc) : r.doc}`;
    for (const s of [`Cliente: ${r.name}`, id, r.address && `Domicilio: ${r.address}`, `Condición frente al IVA: ${VAT_CONDITIONS.find((c) => c.code === r.condition)?.label ?? r.condition}`, `Condición de venta: ${v.payment}`]) if (s) y = block(s, L, y, R - L);
    const dates = [v.service && `Período del servicio: ${dmy(v.service.from)} al ${dmy(v.service.to)}`, v.due && `Vencimiento del pago: ${dmy(v.due)}`].filter(Boolean).join(" · ");
    if (dates) y = block(dates, L, y, R - L);
    const credit = v.fce && !("annuls" in v.fce) ? v.fce : null;
    if (credit) {
        y = block(`CBU del emisor: ${credit.cbu} · Transmisión: ${TRANSFER[credit.transfer]}`, L, y, R - L);
        if (credit.deliveryNotes) y = block(`Remitos: ${credit.deliveryNotes}`, L, y, R - L);
    }
    if (v.fce && "annuls" in v.fce) y = block(v.fce.annuls ? "Anula un comprobante rechazado por el cliente" : "Ajuste: no anula la factura", L, y, R - L);
    if (v.associated) y = block(`Comprobante asociado: ${String(v.associated.code).padStart(3, "0")} ${number(v.associated.point, v.associated.number)} del ${dmy(v.associated.date)}`, L, y, R - L);
    if (v.currency !== "PES") y = block(`Moneda: ${v.currency === "DOL" ? "dólares estadounidenses" : "euros"} · Tipo de cambio: $ ${plain(D(auth.rate))}${v.paidInCurrency && v.kind === "FACTURA" ? " · Se cancela en la misma moneda" : ""}`, L, y, R - L);
    rule(y + 4); y -= 12;
    tableHead();
    for (const l of v.lines) {
        const text = wrap(regular, clean(l.description), 9, 255);
        room(12, true);
        right(plain(l.quantity), cols.qty, y); right(l.price.decimalPlaces() > 2 ? plain(l.price) : money(l.price), cols.price, y);
        if (withVat) right(l.vat === "EXENTO" ? "Exento" : l.vat === "NO_GRAVADO" ? "No grav." : `${l.vat!.replace(".", ",")} %`, cols.rate, y);
        right(money(l.amount), R, y);
        for (const t of text) { room(12, true); put(t, L, y); y -= 12; }
        y -= 3;
    }

    // El cierre va entero en una hoja: totales, leyendas, CAE y QR.
    room(credit ? 370 : 270);
    rule(y + 6); y -= 8;
    const total = (label: string, value: string, font = regular, size = 9) => { right(label, 460, y, size, font); right(value, R, y, size, font); y -= size + 5; };
    if (discriminates) {
        total("Neto gravado", money(v.totals.net));
        if (!v.totals.exempt.isZero()) total("Exento", money(v.totals.exempt));
        if (!v.totals.untaxed.isZero()) total("No gravado", money(v.totals.untaxed));
        for (const i of v.vat) total(`IVA ${i.rate.replace(".", ",")} %`, money(i.amount));
    }
    total(`TOTAL ${symbol}`, money(v.totals.total), bold, 12);
    y -= 4;
    if (credit) { y = block(`Son ${v.currency === "PES" ? "pesos" : v.currency === "DOL" ? "dólares estadounidenses" : "euros"}: ${amountInWords(v.totals.total.toFixed(2))}`, L, y, R - L) - 4; y = block(LEGEND_FCE, L, y, R - L, 7) - 4; }
    if (v.letter === "A" && r.condition !== 1) y = block(LEGEND_MONOTRIBUTO, L, y, R - L, 8) - 4;
    if (v.letter === "B" && r.condition === 5) {
        // RG 5614/2024, que reglamenta la Ley 27.743.
        put("Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)", L, y, 8, bold); y -= 12;
        put(`IVA Contenido: ${symbol} ${money(v.totals.vat)}`, L, y, 8); y -= 11;
        put(`Otros Impuestos Nacionales Indirectos: ${symbol} ${money(D(0))}`, L, y, 8); y -= 14;
    }
    const matrix = qrMatrix(qrUrl({ date: v.date, cuit: v.issuer.cuit, point: v.point, code: v.code, number: auth.number, total: v.totals.total.toFixed(2), currency: v.currency, rate: auth.rate, docType: v.letter === "E" || r.docType === DOC_TYPE_SIN_IDENTIFICAR ? null : r.docType, doc: r.doc, cae: auth.cae }));
    const unit = 1.5, top = y - 6;
    // Fondo blanco con el margen que piden los lectores.
    page.drawRectangle({ x: L, y: top - (matrix.length + 8) * unit, width: (matrix.length + 8) * unit, height: (matrix.length + 8) * unit, color: rgb(1, 1, 1) });
    const path = matrix.flatMap((row, i) => row.flatMap((on, j) => (on ? [`M${j + 4} ${i + 4}h1v1h-1z`] : []))).join("");
    page.drawSvgPath(path, { x: L, y: top, scale: unit, color: rgb(0, 0, 0) });
    right(`CAE N.º: ${auth.cae}`, R, top - 40, 10, bold);
    right(`Vencimiento del CAE: ${auth.caeDue.replace(/^(\d{4})(\d{2})(\d{2})$/, "$3/$2/$1")}`, R, top - 55, 10);
    right(test ? "Autorizado en el ambiente de prueba de ARCA: sin validez fiscal" : "Comprobante autorizado por ARCA", R, top - 70, 8);

    doc.getPages().forEach((p, i, all) => p.drawText(`Hoja ${i + 1} de ${all.length}`, { x: R - 50, y: 30, size: 8, font: regular }));
    return doc.save();
}

export const voucherPdfName = (v: Voucher, auth: Pick<Authorization, "number">) => `${v.kind.toLowerCase()}${v.fce ? "-mipyme" : ""}-${v.letter}-${String(v.point).padStart(5, "0")}-${String(auth.number).padStart(8, "0")}.pdf`;

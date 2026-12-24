"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { IssuedView } from "@/lib/arca-billing/issue";
import type { OriginalView, VoucherPreview } from "@/lib/arca-billing/preview-types";
import type { ProductView } from "@/lib/arca-billing/product-types";
import type { ForeignTables } from "@/lib/arca-billing/emit";
import type { BillingService } from "@/lib/arca-billing/services";
import type { VoucherKind } from "@/lib/arca-billing/voucher";
import { requestCuitLookup } from "@/lib/arca-lookup-client";
import { recordDataFromArca } from "@/lib/counterparty-input";
import { formatMoney } from "@/lib/format";
import { plainNumber, SALE_CONDITIONS } from "@/lib/arca-billing/product-types";
import { ActivitySelect, type Activities } from "./products";

export const KIND: Record<VoucherKind, string> = { FACTURA: "Factura", DEBITO: "Nota de débito", CREDITO: "Nota de crédito" };
/** Los códigos de las MiPyME son los comunes más 200. */
export const voucherName = ({ kind, letter, code }: { kind: VoucherKind; letter: string; code: number }) => `${code < 200 ? KIND[kind] : kind === "FACTURA" ? "Factura de crédito MiPyME" : `${KIND[kind]} MiPyME`} ${letter}`;
const STATUS = { AUTHORIZED: "Autorizado", REJECTED: "Rechazado por ARCA", RESERVED: "Sin respuesta de ARCA" } as const;
/** Condiciones de quien compra en el país, según ARCA. */
const CONDITIONS = [[1, "Responsable inscripto"], [6, "Monotributo"], [4, "Exento"], [5, "Consumidor final"], [13, "Monotributista social"], [16, "Monotributo promovido"], [7, "No categorizado"], [10, "Liberado Ley 19.640"], [15, "No alcanzado"]] as const;
export const SYMBOL = { PES: "$", DOL: "USD", "060": "EUR" } as const;
/** Lo que puede corregir una nota, por código de ARCA. */
const ORIGINALS = [[1, "Factura A"], [2, "Nota de débito A"], [3, "Nota de crédito A"], [6, "Factura B"], [7, "Nota de débito B"], [8, "Nota de crédito B"], [11, "Factura C"], [12, "Nota de débito C"], [13, "Nota de crédito C"]].flatMap(([code, label]) => [[code, label], [Number(code) + 200, `${label} MiPyME`]] as [number, string][]).sort(([a], [b]) => a - b);
/** Cómo circula una MiPyME si el emisor quiere descontarla. */
const TRANSFER = [["SCA", "Sistema de circulación abierta (bancos)"], ["ADC", "Agente de depósito colectivo (mercado de capitales)"]] as const;
const MAILED = { SENT: "Enviado a", SENDING: "Envío sin confirmar a", FAILED: "No se envió a" } as const;
export const dmy = (iso: string) => iso.split("-").reverse().join("/");
interface Line { key: number; productId: string; description: string; quantity: string; price: string }
const emptyLine = (key: number): Line => ({ key, productId: "", description: "", quantity: "1", price: "" });


export function Vouchers({ clientId, enabled, canEdit, products, activities, initial, today, mailbox, services, cbu }: { services: BillingService[]; cbu: string; mailbox: string | null; clientId: string; enabled: boolean; canEdit: boolean; products: ProductView[]; activities: Activities; initial: IssuedView[]; today: string }) {
    const router = useRouter();
    const [vouchers, setVouchers] = useState(initial);
    const [form, setForm] = useState<{ id: string; kind: VoucherKind; original?: IssuedView } | null>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
    const [mailing, setMailing] = useState<{ voucher: string; id: string } | null>(null);
    const [reviewing, setReviewing] = useState<string | null>(null);

    async function call(url: string, method: "POST" | "PATCH", body: unknown, cut?: string) {
        setBusy(true); setMessage(null);
        try {
            const response = await fetch(`/api/clients/${clientId}/billing-vouchers${url}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
            const data = await response.json().catch(() => null);
            if (response.ok) return data;
            // Sin una respuesta propia no se sabe si se emitió: la lista lo aclara.
            setMessage({ tone: "alert", text: data?.error?.message ?? cut ?? "No llegó la respuesta. Recargá la página y fijate acá y en Ventas: si el comprobante figura, no lo emitas de nuevo." });
        } catch { setMessage({ tone: "alert", text: cut ?? "Se cortó la conexión. Recargá la página y fijate acá y en Ventas: si el comprobante figura, no lo emitas de nuevo." }); }
        finally { setBusy(false); }
        return null;
    }
    function settled(data: { voucherId: string; vouchers: IssuedView[] }) {
        setVouchers(data.vouchers);
        const v = data.vouchers.find((x) => x.id === data.voucherId);
        if (v?.status === "AUTHORIZED") setMessage(v.registered ? { tone: "status", text: `${voucherName(v)} ${v.label} autorizada por ARCA y registrada en ventas.` } : { tone: "alert", text: `ARCA autorizó ${v.label}, pero falta registrarla en ventas. Tocá «Registrar en ventas».` });
        else if (v?.status === "REJECTED") setMessage({ tone: "alert", text: `ARCA la rechazó: ${v.messages.map((m) => m.text).join(" · ") || "sin detalle"}. No se emitió.` });
        else setMessage({ tone: "alert", text: "ARCA no confirmó la respuesta. No la emitas de nuevo: esperá unos minutos y tocá «Consultar en ARCA»." });
        router.refresh();
    }
    const retry = async (id: string) => { const data = await call("", "POST", { action: "retry", id }); if (data) settled(data); };
    const usable = products.filter((p) => p.active);
    const start = (kind: VoucherKind, original?: IssuedView) => { setMessage(null); setForm({ id: crypto.randomUUID(), kind, original }); };

    return (
        <section className="card stack" style={{ marginBottom: "var(--spacing-lg)" }}>
            <h2 style={{ fontSize: "1.25rem" }}>Comprobantes</h2>
            <p className="muted">Los emitidos están en <Link href={`/client/${clientId}/comprobantes?libro=ventas`}>Ventas</Link>, con su PDF, sus notas y su envío. Acá quedan sólo los que falta resolver.</p>
            {message && <p role={message.tone} className={message.tone === "alert" ? "text-error" : undefined}>{message.text}</p>}
            {canEdit && enabled && !form && (usable.length ? <div><button type="button" className="btn btn-primary" onClick={() => start("FACTURA")}>Nuevo comprobante</button></div> : <p>Para facturar, primero agregá los productos o servicios del cliente.</p>)}
            {form && <VoucherForm key={form.id} {...form} services={services} cbu={cbu} products={usable} activities={activities} today={today} busy={busy} call={call} onClose={() => setForm(null)} onDone={(data) => { setForm(null); settled(data); }} />}
            {vouchers.length > 0 && <div style={{ overflowX: "auto" }}><table className="table table-cards" style={{ width: "100%" }}>
                <thead><tr><th>Fecha</th><th>Comprobante</th><th>Cliente</th><th className="num">Total</th><th>Estado</th><th>Acciones</th></tr></thead>
                <tbody>{vouchers.map((v) => <tr key={v.id}>
                    <td data-label="Fecha">{dmy(v.date)}</td><td data-label="Comprobante">{voucherName(v)} {v.label}</td><td data-label="Cliente">{v.receiver}</td><td className="num" data-label="Total">{SYMBOL[v.currency]} {formatMoney(v.total)}</td>
                    <td data-label="Estado">{v.email && <small className="muted" style={{ display: "block" }}>{MAILED[v.email.status]} {v.email.to}</small>}{STATUS[v.status]}{v.status === "AUTHORIZED" && !v.registered && " · falta en ventas"}{v.status === "REJECTED" && v.messages[0] && <small className="muted"> · {v.messages[0].text}</small>}</td>
                    <td data-label="Acciones"><div style={{ display: "flex", gap: "var(--spacing-xs)", flexWrap: "wrap" }}>
                        {v.status === "AUTHORIZED" && <a className="btn btn-secondary" href={`/api/clients/${clientId}/billing-vouchers/${v.id}`}>PDF</a>}
                        {canEdit && mailbox && v.status === "AUTHORIZED" && <button type="button" className="btn btn-secondary" aria-expanded={mailing?.voucher === v.id} onClick={() => setMailing(mailing?.voucher === v.id ? null : { voucher: v.id, id: crypto.randomUUID() })}>Enviar por mail</button>}
                        {canEdit && v.status === "RESERVED" && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void retry(v.id)}>Consultar en ARCA</button>}
                        {canEdit && v.status === "AUTHORIZED" && !v.registered && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void retry(v.id)}>Registrar en ventas</button>}
                        {canEdit && enabled && !form && v.status === "AUTHORIZED" && <><button type="button" className="btn btn-secondary" onClick={() => start("CREDITO", v)}>Nota de crédito</button><button type="button" className="btn btn-secondary" onClick={() => start("DEBITO", v)}>Nota de débito</button></>}
                        {canEdit && v.items.length > 0 && <button type="button" className="btn btn-secondary" aria-expanded={reviewing === v.id} onClick={() => setReviewing(reviewing === v.id ? null : v.id)}>Actividades</button>}
                    </div>
                    {mailing?.voucher === v.id && <form className="stack" style={{ marginTop: "var(--spacing-sm)" }} onSubmit={async (e: FormEvent<HTMLFormElement>) => {
                        e.preventDefault();
                        const data = await call(`/${v.id}/email`, "POST", { id: mailing.id, ...Object.fromEntries(new FormData(e.currentTarget)) }, "Se cortó la conexión. Antes de repetirlo, recargá la página y fijate cómo quedó el envío.");
                        // Otro intento es otro envío.
                        if (!data) return setMailing({ ...mailing, id: crypto.randomUUID() });
                        setVouchers(data.vouchers); setMailing(null); setMessage({ tone: "status", text: `${voucherName(v)} ${v.label} enviada desde ${mailbox}.` }); router.refresh();
                    }}>
                        <p className="muted">Sale desde {mailbox}, con el PDF adjunto.</p>
                        <label className="field"><span>Mail de quien lo recibe</span><input className="input" type="email" name="to" required maxLength={254} defaultValue={v.email?.to} /></label>
                        <label className="field"><span>Mensaje</span><textarea className="input" name="message" required maxLength={2000} rows={5} defaultValue={`Hola:\n\nTe adjunto la ${voucherName(v)} ${v.label} por ${SYMBOL[v.currency]} ${formatMoney(v.total)}.\n\nSaludos.`} /></label>
                        <div><button className="btn btn-primary" disabled={busy}>{busy ? "Enviando…" : "Enviar"}</button></div>
                    </form>}
                    {reviewing === v.id && v.items.map((item) => {
                        const change = async (next: Partial<typeof item>) => { const data = await call(`/${v.id}`, "PATCH", { ...item, ...next }); if (data) { setVouchers(data.vouchers); setMessage({ tone: "status", text: "Actividad cambiada. El comprobante no se modificó." }); router.refresh(); } };
                        return <fieldset key={item.position} className="stack" style={{ marginTop: "var(--spacing-sm)" }}><legend>{item.description}</legend>
                            {activities.arca.length > 0 && <ActivitySelect label="Actividad para IVA" options={activities.arca} value={item.activityCode ?? ""} disabled={busy} onChange={(activityCode) => void change({ activityCode })} />}
                            {activities.iibb.length > 0 && <ActivitySelect label="Actividad para Ingresos Brutos" options={activities.iibb} value={item.iibbActivityCode ?? ""} disabled={busy} onChange={(iibbActivityCode) => void change({ iibbActivityCode })} />}
                        </fieldset>;
                    })}</td>
                </tr>)}</tbody>
            </table></div>}
        </section>
    );
}

/** `portal`: la usa el cliente en su acceso. Sin actividades ni comprobantes de otros sistemas: eso lo ve el estudio. */
export function VoucherForm({ id, kind: initialKind, original, products, activities, today, busy, call, onClose, onDone, services, cbu: knownCbu, portal = false }: { portal?: boolean; services: BillingService[]; /** El último que se usó. */ cbu: string;
    id: string; kind: VoucherKind; original?: IssuedView; products: ProductView[]; activities: Activities; today: string; busy: boolean;
    call: (url: string, method: "POST", body: unknown) => Promise<{ countries: ForeignTables["countries"]; kinds: ForeignTables["kinds"]; preview: VoucherPreview; original: OriginalView; voucherId: string; vouchers: IssuedView[] } | null>; onClose: () => void; onDone: (data: { voucherId: string; vouchers: IssuedView[] }) => void;
}) {
    const [kind, setKind] = useState(initialKind);
    // Nota sobre un comprobante de otro sistema: se busca por número.
    const [ref, setRef] = useState({ code: activities.discriminatesVat ? 1 : 11, point: "", number: "" });
    const [found, setFound] = useState<OriginalView | null>(null);
    const [doc, setDoc] = useState({ type: "80", number: "" });
    const [tables, setTables] = useState<ForeignTables | null>(null);
    const [foreign, setForeign] = useState({ country: "", kind: "", taxId: "" });
    const [fce, setFce] = useState({ on: false, cbu: knownCbu, transfer: "", deliveryNotes: "" });
    const [annuls, setAnnuls] = useState("");
    const [receiver, setReceiver] = useState({ name: "", address: "", condition: "" });
    const [lookup, setLookup] = useState("");
    const [head, setHead] = useState({ date: today, from: today, to: today, due: today, payment: SALE_CONDITIONS[0] as string, currency: original?.currency ?? "PES", paidInCurrency: false });
    // La nota arranca con los renglones del original; si el producto ya no coincide, se elige.
    const [lines, setLines] = useState<Line[]>(original ? original.lines.map((l, key) => ({ key, description: l.description, quantity: l.quantity.replace(".", ","), price: l.price.replace(".", ","), productId: products.find((p) => p.name === l.description)?.id ?? "" })) : [emptyLine(0)]);
    const [review, setReview] = useState<{ input: unknown; preview: VoucherPreview } | null>(null);
    const chosen = lines.map((l) => products.find((p) => p.id === l.productId));
    const hasService = chosen.some((p) => p?.kind === "SERVICE");
    const external = kind !== "FACTURA" && !original;
    const corrects = original ? `${voucherName(original)} ${original.label}` : external && found ? `${ORIGINALS.find(([c]) => c === ref.code)?.[1]} ${ref.point.padStart(5, "0")}-${ref.number.padStart(8, "0")}` : null;
    const netPrice = original ? original.letter === "A" : external ? ref.code % 200 <= 3 : [1, 6, 13, 16].includes(Number(receiver.condition));
    const abroad = original ? original.letter === "E" : doc.type === "E", credit = kind === "FACTURA" && fce.on && doc.type === "80";
    const correctsFce = kind !== "FACTURA" && (original ? original.code : ref.code) > 200;
    // ARCA nombra cada tipo como «PAÍS - Persona Jurídica»: si el país no coincide, se muestran todos.
    const country = tables?.countries.find((c) => String(c.code) === foreign.country)?.name.toUpperCase();
    const matching = tables?.kinds.filter((k) => country && k.name.toUpperCase().startsWith(country)) ?? [], kinds = matching.length ? matching : tables?.kinds ?? [];
    const edit = (key: number, change: Partial<Line>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...change } : l)));

    const clearReceiver = () => { setDoc({ type: "80", number: "" }); setReceiver({ name: "", address: "", condition: "" }); setLookup(""); };
    const forget = () => { setFound(null); clearReceiver(); setHead((h) => ({ ...h, currency: "PES", paidInCurrency: false })); };
    async function findOriginal() {
        const data = await call("", "POST", { action: "original", original: ref });
        if (!data) return;
        const { original: o } = data;
        setFound(o);
        setHead((h) => ({ ...h, currency: o.currency, paidInCurrency: false }));
        setDoc({ type: String(o.receiver.docType), number: o.receiver.docType === 99 ? "" : o.receiver.doc });
        setReceiver({ name: o.receiver.name, address: "", condition: o.receiver.condition?.toString() ?? "" });
        if (!o.associatedId && o.receiver.docType === 80) await find(o.receiver.doc);
    }
    async function find(cuit = doc.number) {
        setLookup("Consultando ARCA…");
        const answer = await requestCuitLookup(cuit, fetch, portal ? "/api/facturacion/cuit" : undefined);
        if (answer.status !== "FOUND") return setLookup(answer.status === "NOT_FOUND" ? "ARCA no informa ese CUIT." : answer.message);
        const data = recordDataFromArca(answer.person);
        setReceiver({ name: data.name ?? "", address: [data.address, data.locality].filter(Boolean).join(", "), condition: data.vatConditionCode?.toString() ?? "" });
        setLookup(data.vatConditionCode === null ? "Completá la condición de IVA: ARCA no la informa con claridad." : "Datos traídos de ARCA.");
    }
    async function chooseDoc(type: string) {
        setDoc({ type, number: "" }); setReceiver({ name: "", address: "", condition: "" }); setLookup(""); setFce({ ...fce, on: false });
        if (type !== "E" || tables) return;
        const data = await call("", "POST", { action: "countries" });
        if (data) setTables({ countries: data.countries, kinds: data.kinds }); else setDoc({ type: "80", number: "" });
    }
    async function check(e: FormEvent) {
        e.preventDefault();
        const final = doc.type !== "80";
        const input = {
            id, kind, date: head.date, ...(hasService ? { service: { from: head.from, to: head.to } } : {}), ...(hasService || credit ? { due: head.due } : {}),
            ...(credit ? { fce: { cbu: fce.cbu, transfer: fce.transfer, deliveryNotes: fce.deliveryNotes } } : {}), ...(correctsFce ? { annuls: annuls === "S" } : {}), payment: head.payment, currency: head.currency, paidInCurrency: head.paidInCurrency,
            receiver: doc.type === "E" ? { condition: 9, docType: 80, doc: foreign.kind, name: receiver.name, address: receiver.address, country: Number(foreign.country), taxId: foreign.taxId } : { condition: final ? 5 : Number(receiver.condition), docType: Number(doc.type), doc: doc.number, name: receiver.name || (doc.type === "99" ? "Consumidor final" : ""), address: receiver.address },
            lines: lines.map((l) => ({ productId: l.productId, description: l.description, quantity: plainNumber(l.quantity), price: plainNumber(l.price) })), associatedId: original?.id ?? (external ? found?.associatedId : undefined) ?? undefined,
            ...(external && found ? { associated: { ...ref, date: found.date } } : {}),
        };
        const data = await call("", "POST", { action: "preview", input });
        if (data) setReview({ input, preview: data.preview });
    }

    if (review) {
        const { preview: p } = review, symbol = SYMBOL[p.currency], money = (s: string) => `${symbol} ${formatMoney(s)}`;
        const name = (list: Activities["arca"], code: string | null) => (code ? `${code} · ${list.find((a) => a.code === code)?.description ?? ""}` : "—");
        return (
            <div className="stack" role="group" aria-label="Revisión antes de emitir">
                <h3>{voucherName(p)} · punto de venta {String(p.point).padStart(5, "0")}</h3>
                <p><strong>{p.receiver.name}</strong> · {p.receiver.taxId ? `identificación ${p.receiver.taxId}${tables ? ` · ${tables.countries.find((c) => c.code === p.receiver.country)?.name ?? ""}` : ""}` : p.receiver.docType === 80 ? `CUIT ${p.receiver.doc}` : p.receiver.docType === 96 ? `DNI ${p.receiver.doc}` : "sin identificar"} · {p.receiver.condition === 9 ? "Cliente del exterior" : CONDITIONS.find(([c]) => c === p.receiver.condition)?.[1]}{p.receiver.address && ` · ${p.receiver.address}`}</p>
                <p>Fecha {dmy(p.date)} · {p.payment}{p.service && ` · período ${dmy(p.service.from)} al ${dmy(p.service.to)}`}{p.due && ` · vence ${dmy(p.due)}`}{corrects && ` · corrige ${corrects}`}</p>
                {p.fce && <p>{"cbu" in p.fce ? `CBU ${p.fce.cbu} · ${TRANSFER.find(([c]) => c === (p.fce as { transfer: string }).transfer)?.[1]}${p.fce.deliveryNotes ? ` · remitos ${p.fce.deliveryNotes}` : ""}. El cliente tiene un plazo para aceptarla o rechazarla en ARCA.` : p.fce.annuls ? "Anula un comprobante que el cliente rechazó." : "Ajuste: no anula la factura."}</p>}
                <div style={{ overflowX: "auto" }}><table className="table" style={{ width: "100%" }}>
                    <thead><tr><th>Descripción</th><th style={{ textAlign: "right" }}>Cantidad</th><th style={{ textAlign: "right" }}>Importe</th><th>IVA</th>{!portal && <><th>Actividad IVA</th><th>Actividad IIBB</th></>}</tr></thead>
                    <tbody>{p.lines.map((l, i) => <tr key={i}><td>{l.description}</td><td style={{ textAlign: "right" }}>{l.quantity}</td><td style={{ textAlign: "right" }}>{money(l.amount)}</td><td>{l.vat === "EXENTO" ? "Exento" : l.vat === "NO_GRAVADO" ? "No gravado" : l.vat ? `${l.vat.replace(".", ",")} %` : "—"}</td>{!portal && <><td>{name(activities.arca, l.activityCode)}</td><td>{name(activities.iibb, l.iibbActivityCode)}</td></>}</tr>)}</tbody>
                </table></div>
                <p>{p.vat.length > 0 && <>Neto {money(p.totals.net)} · {p.vat.map((v) => `IVA ${v.rate.replace(".", ",")} % ${money(v.amount)}`).join(" · ")}<br /></>}<strong>Total {money(p.totals.total)}</strong></p>
                {p.currency !== "PES" && <p className="muted">La cotización la da ARCA al emitir. {!portal && " En ventas se registra en pesos."}</p>}
                <p>Al emitir, ARCA la registra a {portal ? "tu nombre" : "nombre del cliente"}. No se puede borrar: se corrige con una nota.</p>
                <div style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => { const data = await call("", "POST", { action: "issue", input: review.input, confirm: p.confirm }); if (data) onDone(data); }}>{busy ? "Emitiendo…" : `Emitir por ${money(p.totals.total)}`}</button>
                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setReview(null)}>Corregir</button>
                </div>
            </div>
        );
    }

    const field = (label: string, key: "date" | "from" | "to" | "due") => <label className="field"><span>{label}</span><input className="input" type="date" required value={head[key]} onChange={(e) => setHead({ ...head, [key]: e.target.value })} /></label>;
    const row = { display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "end" } as const;
    return (
        <form className="stack" onSubmit={check}>
            <h3>{KIND[kind]}{corrects && ` · corrige ${corrects}`}</h3>
            {!original && !portal && <div style={row}>
                <label className="field"><span>Tipo de comprobante</span><select className="input" value={kind} onChange={(e) => { setKind(e.target.value as VoucherKind); forget(); }}>{Object.entries(KIND).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                {external && <>
                    <label className="field"><span>Comprobante que corrige</span><select className="input" value={ref.code} onChange={(e) => { setRef({ ...ref, code: Number(e.target.value) }); forget(); }}>{ORIGINALS.filter(([code]) => (code % 200 < 11) === activities.discriminatesVat).map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>
                    <label className="field"><span>Punto de venta</span><input className="input" inputMode="numeric" pattern="[0-9]{1,5}" required maxLength={5} value={ref.point} onChange={(e) => { setRef({ ...ref, point: e.target.value.trim() }); forget(); }} /></label>
                    <label className="field"><span>Número del comprobante</span><input className="input" inputMode="numeric" pattern="[0-9]{1,8}" required maxLength={8} value={ref.number} onChange={(e) => { setRef({ ...ref, number: e.target.value.trim() }); forget(); }} /></label>
                    <button type="button" className="btn btn-secondary" disabled={busy || !ref.point || !ref.number} onClick={() => void findOriginal()}>{busy ? "Buscando…" : "Buscar comprobante"}</button>
                </>}
            </div>}
            {external && <p role="status" className="muted">{found ? `Encontrado: ${dmy(found.date)} · ${found.receiver.name || "cliente sin nombre"} · total ${SYMBOL[found.currency]} ${formatMoney(found.total)}. La nota va a ese mismo cliente.` : "Sirve para comprobantes emitidos en ARCA o con otro sistema. Buscalo para completar el cliente y la fecha."}</p>}
            {external && found && !found.inArca && <label><input type="checkbox" required /> ARCA no lo muestra por esta vía: se tomó de las ventas cargadas. Confirmo que el original está en pesos.</label>}
            {original ? <p className="muted">Va a nombre de {original.receiver}, en la misma moneda. Dejá sólo lo que corresponda ajustar.</p> : (!external || (found && !found.associatedId)) && <>
                <div style={row}>
                    <label className="field"><span>Documento del cliente</span><select className="input" disabled={external} value={doc.type} onChange={(e) => void chooseDoc(e.target.value)}><option value="80">CUIT</option><option value="96">DNI (consumidor final)</option><option value="99">Consumidor final sin identificar</option>{kind === "FACTURA" && services.includes("WSFEX") && <option value="E">Cliente del exterior (factura E)</option>}</select></label>
                    {doc.type !== "99" && doc.type !== "E" && <label className="field"><span>Número</span><input className="input" inputMode="numeric" required readOnly={external} maxLength={13} value={doc.number} onChange={(e) => setDoc({ ...doc, number: e.target.value })} /></label>}
                    {doc.type === "80" && <button type="button" className="btn btn-secondary" disabled={!doc.number.trim()} onClick={() => void find()}>Buscar en ARCA</button>}
                </div>
                <p role="status" className="muted">{lookup}</p>
                {doc.type === "E" && (tables ? <div style={row}>
                    <label className="field"><span>País</span><select className="input" required value={foreign.country} onChange={(e) => setForeign({ ...foreign, country: e.target.value, kind: "" })}><option value="" disabled>Elegir</option>{tables.countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
                    <label className="field"><span>Tipo de cliente</span><select className="input" required disabled={!foreign.country} value={foreign.kind} onChange={(e) => setForeign({ ...foreign, kind: e.target.value })}><option value="" disabled>Elegir</option>{kinds.map((k) => <option key={k.doc} value={k.doc}>{k.name}</option>)}</select></label>
                    <label className="field"><span>Identificación fiscal en su país</span><input className="input" required maxLength={50} value={foreign.taxId} onChange={(e) => setForeign({ ...foreign, taxId: e.target.value })} /></label>
                </div> : <p role="status" className="muted">Trayendo la lista de países de ARCA…</p>)}
                {doc.type !== "99" && <div style={row}>
                    <label className="field"><span>Nombre</span><input className="input" required maxLength={200} value={receiver.name} onChange={(e) => setReceiver({ ...receiver, name: e.target.value })} /></label>
                    <label className="field"><span>Domicilio</span><input className="input" required={doc.type === "E"} maxLength={300} value={receiver.address} onChange={(e) => setReceiver({ ...receiver, address: e.target.value })} /></label>
                    {doc.type === "80" && <label className="field"><span>Condición de IVA</span><select className="input" required value={receiver.condition} onChange={(e) => setReceiver({ ...receiver, condition: e.target.value })}><option value="" disabled>Elegir</option>{CONDITIONS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>}
                </div>}
            </>}
            {kind === "FACTURA" && doc.type === "80" && <label><input type="checkbox" checked={fce.on} onChange={(e) => setFce({ ...fce, on: e.target.checked })} /> Es factura de crédito MiPyME (para empresas grandes)</label>}
            {credit && <>
                <p className="muted">La exige la ley cuando una MiPyME le factura a una empresa grande desde el monto que fija ARCA. Si corresponde y hacés una factura común, ARCA la rechaza y te avisa. El CBU tiene que estar registrado en ARCA.</p>
                <div style={row}>
                    <label className="field"><span>CBU donde se cobra</span><input className="input" inputMode="numeric" required maxLength={30} value={fce.cbu} onChange={(e) => setFce({ ...fce, cbu: e.target.value })} /></label>
                    <label className="field"><span>Forma de transmisión</span><select className="input" required value={fce.transfer} onChange={(e) => setFce({ ...fce, transfer: e.target.value })}><option value="" disabled>Elegir</option>{TRANSFER.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>
                    <label className="field"><span>Remitos (opcional)</span><input className="input" maxLength={300} value={fce.deliveryNotes} onChange={(e) => setFce({ ...fce, deliveryNotes: e.target.value })} /></label>
                </div>
            </>}
            {correctsFce && <label className="field"><span>¿El cliente rechazó la factura en ARCA?</span><select className="input" required value={annuls} onChange={(e) => setAnnuls(e.target.value)}><option value="" disabled>Elegir</option><option value="N">No: es un ajuste</option><option value="S">Sí: esta nota la anula</option></select></label>}
            {lines.map((l, i) => <fieldset key={l.key} style={row}><legend>Renglón {i + 1}</legend>
                <label className="field"><span>Producto o servicio</span><select className="input" required value={l.productId} onChange={(e) => edit(l.key, { productId: e.target.value, description: products.find((p) => p.id === e.target.value)?.name ?? "" })}><option value="" disabled>Elegir</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
                <label className="field"><span>Descripción</span><input className="input" required maxLength={1000} value={l.description} onChange={(e) => edit(l.key, { description: e.target.value })} /></label>
                <label className="field"><span>Cantidad</span><input className="input" inputMode="decimal" required value={l.quantity} onChange={(e) => edit(l.key, { quantity: e.target.value })} /></label>
                <label className="field"><span>Precio {abroad ? "sin IVA" : activities.discriminatesVat ? (netPrice ? "sin IVA" : "final, con IVA") : "final"}</span><input className="input" inputMode="decimal" required value={l.price} onChange={(e) => edit(l.key, { price: e.target.value })} /></label>
                {lines.length > 1 && <button type="button" className="btn btn-secondary" aria-label={`Quitar el renglón ${i + 1}`} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}>Quitar</button>}
            </fieldset>)}
            <div><button type="button" className="btn btn-secondary" onClick={() => setLines([...lines, emptyLine(Math.max(...lines.map((l) => l.key)) + 1)])}>Agregar renglón</button></div>
            <div style={row}>
                {field("Fecha", "date")}
                {hasService && <>{field("Servicio desde", "from")}{field("Servicio hasta", "to")}</>}
                {(hasService || credit) && field("Vencimiento del pago", "due")}
                <label className="field"><span>Condición de venta</span><select className="input" value={head.payment} onChange={(e) => setHead({ ...head, payment: e.target.value })}>{SALE_CONDITIONS.map((c) => <option key={c}>{c}</option>)}</select></label>
                {!original && !external && <label className="field"><span>Moneda</span><select className="input" value={head.currency} onChange={(e) => setHead({ ...head, currency: e.target.value as typeof head.currency, paidInCurrency: false })}><option value="PES">Pesos</option><option value="DOL">Dólares</option><option value="060">Euros</option></select></label>}
            </div>
            {!original && !external && head.currency !== "PES" && <label><input type="checkbox" checked={head.paidInCurrency} onChange={(e) => setHead({ ...head, paidInCurrency: e.target.checked })} /> El cliente paga en esa misma moneda</label>}
            <div style={{ display: "flex", gap: "var(--spacing-sm)" }}><button className="btn btn-primary" disabled={busy || (external && !found)}>Revisar</button><button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancelar</button></div>
        </form>
    );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { IssuerView } from "@/lib/arca-billing/issuer";
import type { PrintSuggestion } from "@/lib/arca-billing/print-suggestion";
import type { BillingService } from "@/lib/arca-billing/services";

const STATUS = {
    OK: "Delegación activa",
    NO_POINTS: "Delegó, pero falta el punto de venta",
    NOT_DELEGATED: "ARCA todavía no reconoce la delegación",
} as const;
const HINT = {
    OK: "",
    NO_POINTS: "Creá el punto de venta del paso 3 y volvé a comprobar.",
    NOT_DELEGATED: "Revisá los pasos 1 y 2. Si los hiciste recién, puede demorar hasta 12 horas: ARCA renueva el permiso del estudio en ese plazo.",
} as const;

export function IssuerSetup({ clientId, representative, initial, canEdit, letters, isOwner, client }: { clientId: string; representative: string | null; initial: IssuerView[]; canEdit: boolean; letters: string; isOwner: boolean; client: { name: string; address: string } }) {
    const router = useRouter();
    const [issuers, setIssuers] = useState(initial);
    const [busy, setBusy] = useState<BillingService | null>(null);
    const [error, setError] = useState<{ service: BillingService; text: string } | null>(null);

    async function send(method: "POST" | "PUT" | "PATCH", service: BillingService, extra: { point?: number; enabled?: boolean; print?: unknown } = {}) {
        setBusy(service);
        setError(null);
        try {
            const response = await fetch(`/api/clients/${clientId}/billing-issuer`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ service, ...extra }) });
            const data = await response.json().catch(() => null);
            if (response.ok) { setIssuers(data.issuers); router.refresh(); }
            else setError({ service, text: data?.error?.message ?? data?.error ?? "No se pudo completar. Probá de nuevo." });
        } catch {
            setError({ service, text: "Sin conexión. Probá de nuevo." });
        }
        setBusy(null);
    }

    const cards: { service: BillingService; title: string; intro: string; wsName: string; pointType: string }[] = [
        { service: "WSFE", title: `Facturas ${letters}`, intro: "Ventas en el país, en pesos o en moneda extranjera.", wsName: "Facturación Electrónica", pointType: "de factura electrónica para web services, según la condición de IVA del cliente" },
        { service: "WSFEX", title: "Facturas E (exportación)", intro: "Servicios a clientes del exterior; productos, todavía no. Hacelo sólo si el cliente factura afuera.", wsName: "el de exportación (wsfex)", pointType: "«Comprobantes de Exportación - Web Services»" },
    ];
    return cards.map(({ service, title, intro, wsName, pointType }) => {
        const issuer = issuers.find((i) => i.service === service);
        const ready = issuer?.status === "OK" && issuer.point !== null;
        return (
            <section key={service} className="card stack" style={{ marginBottom: "var(--spacing-lg)" }}>
                <h2 style={{ fontSize: "1.25rem" }}>{title}</h2>
                <p className="muted">{intro}</p>
                <p role="status"><strong>{ready ? `Habilitado · punto de venta ${String(issuer.point).padStart(5, "0")}` : issuer ? STATUS[issuer.status] : "Sin comprobar"}</strong>
                    {issuer && <small className="muted"> · comprobado el {new Date(issuer.checkedAt).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short", hourCycle: "h23" })}</small>}</p>
                {issuer && HINT[issuer.status] && <p>{HINT[issuer.status]}</p>}
                <details open={!ready}>
                    <summary>Pasos en ARCA</summary>
                    <ol style={{ paddingLeft: "1.25rem" }}>
                        <li><strong>Con la clave del cliente:</strong> Administrador de Relaciones → Nueva Relación → ARCA → WebServices → {wsName}. Como representante, {representative ? <>el CUIT <strong>{representative}</strong></> : "el CUIT del estudio (se ve en producción)"}.</li>
                        <li><strong>Con la clave del estudio:</strong> aceptá la designación. Después, Nueva Relación en nombre del cliente, el mismo servicio y, como representante, el computador fiscal del estudio.</li>
                        <li><strong>Con la clave del cliente:</strong> Administración de Puntos de Venta y Domicilios → agregá un punto nuevo {pointType}. No uses uno de otro sistema.</li>
                    </ol>
                </details>
                {canEdit && <div style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "end" }}>
                    <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => void send("POST", service)}>{busy === service ? "Consultando…" : "Comprobar en ARCA"}</button>
                    {issuer?.status === "OK" && <label>Punto de venta para emitir{" "}
                        <select className="input" value={issuer.point ?? ""} disabled={busy !== null} onChange={(e) => void send("PUT", service, { point: Number(e.target.value) })}>
                            <option value="" disabled>Elegir</option>
                            {issuer.points.map((p) => <option key={p} value={p}>{String(p).padStart(5, "0")}</option>)}
                        </select></label>}
                </div>}
                {issuer && isOwner && (ready || issuer.enabled) && (issuer.enabled
                    ? <div><button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => void send("PATCH", service, { enabled: false })}>Apagar la emisión</button></div>
                    : <ActivationForm clientId={clientId} print={issuer.print ?? issuers.find((i) => i.print)?.print ?? null} client={client} busy={busy !== null} onSubmit={(print) => void send("PATCH", service, { enabled: true, print })} />)}
                {error?.service === service && <p role="alert" className="text-error">{error.text}</p>}
            </section>
        );
    });
}

/** Lo que ya se usó una vez queda guardado; la primera vez se completa con la constancia, sin pisar lo escrito. */
function ActivationForm({ clientId, print, client, busy, onSubmit }: { clientId: string; print: IssuerView["print"]; client: { name: string; address: string }; busy: boolean; onSubmit: (print: unknown) => void }) {
    const form = useRef<HTMLFormElement>(null);
    const [note, setNote] = useState(print ? "" : "Buscando los datos en la constancia guardada…");
    useEffect(() => {
        if (print) return;
        let live = true;
        fetch(`/api/clients/${clientId}/billing-issuer`).then((r) => (r.ok ? r.json() : Promise.reject())).then((s: PrintSuggestion) => {
            if (!live || !form.current) return;
            for (const key of ["grossIncome", "activityStart"] as const) {
                const input = form.current.elements.namedItem(key) as HTMLInputElement;
                if (!input.value) input.value = s[key];
            }
            setNote(s.note);
        }).catch(() => { if (live) setNote("No se pudieron buscar los datos: completalos a mano."); });
        return () => { live = false; };
    }, [clientId, print]);
    return (
        <form ref={form} className="stack" onSubmit={(e) => { e.preventDefault(); onSubmit(Object.fromEntries(new FormData(e.currentTarget))); }}>
            <h3>Activar la emisión real</h3>
            <p className="muted">Estos datos salen impresos en cada comprobante. Revisalos: desde que la actives, las facturas son válidas ante ARCA.</p>
            <label className="field"><span>Razón social</span><input className="input" name="name" required maxLength={200} defaultValue={print?.name ?? client.name} /></label>
            <label className="field"><span>Domicilio comercial</span><input className="input" name="address" required maxLength={300} defaultValue={print?.address ?? client.address} /></label>
            <label className="field"><span>Ingresos Brutos (número o «Exento»)</span><input className="input" name="grossIncome" required maxLength={40} defaultValue={print?.grossIncome} /></label>
            <label className="field"><span>Inicio de actividades</span><input className="input" name="activityStart" type="date" required defaultValue={print?.activityStart} /></label>
            {note && <p role="status" className="muted">{note}</p>}
            <div><button className="btn btn-primary" disabled={busy}>Activar la emisión</button></div>
        </form>
    );
}

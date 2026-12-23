"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { PRODUCT_VAT, PRODUCT_VAT_LABEL, type ProductView } from "@/lib/arca-billing/product-types";

export interface Activities { discriminatesVat: boolean; arca: { code: string; description: string }[]; iibb: { code: string; description: string }[] }

export function ActivitySelect({ label, name, options, value, onChange, disabled }: { label: string; name?: string; options: Activities["arca"]; value?: string; onChange?: (code: string) => void; disabled?: boolean }) {
    return (
        <label className="field"><span>{label}</span>
            <select className="input" name={name} required disabled={disabled} {...(onChange ? { value: value ?? "", onChange: (e) => onChange(e.target.value) } : { defaultValue: value ?? (options.length === 1 ? options[0].code : "") })}>
                <option value="" disabled>Elegir</option>
                {options.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.description}</option>)}
            </select></label>
    );
}

export function Products({ clientId, initial, activities, canEdit }: { clientId: string; initial: ProductView[]; activities: Activities; canEdit: boolean }) {
    const router = useRouter();
    const [products, setProducts] = useState(initial);
    const [editing, setEditing] = useState<ProductView | "new" | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const { discriminatesVat, arca, iibb } = activities;
    const current = editing === "new" || editing === null ? undefined : editing;

    async function save(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        const form = Object.fromEntries(new FormData(e.currentTarget));
        setBusy(true); setError("");
        try {
            const response = await fetch(`/api/clients/${clientId}/billing-products`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, id: current?.id, active: form.active === "on" || !current }) });
            const data = await response.json().catch(() => null);
            if (response.ok) { setProducts(data.products); setEditing(null); router.refresh(); } else setError(data?.error?.message ?? "No se pudo guardar.");
        } catch { setError("Sin conexión. Probá de nuevo."); }
        setBusy(false);
    }

    return (
        <section className="card stack" style={{ marginBottom: "var(--spacing-lg)" }}>
            <h2 style={{ fontSize: "1.25rem" }}>Productos y servicios</h2>
            <p className="muted">Cada uno lleva su IVA y su actividad. Al facturar elegís el producto y el renglón queda clasificado para IVA e Ingresos Brutos.</p>
            {products.length > 0 && <div style={{ overflowX: "auto" }}><table className="table" style={{ width: "100%" }}>
                <thead><tr><th>Nombre</th><th>Tipo</th>{discriminatesVat && <th>IVA</th>}<th>Actividad IVA</th><th>Actividad IIBB</th>{canEdit && <th aria-label="Acciones" />}</tr></thead>
                <tbody>{products.map((p) => <tr key={p.id}>
                    <td>{p.name}{!p.active && <small className="muted"> · sin uso</small>}</td><td>{p.kind === "PRODUCT" ? "Producto" : "Servicio"}</td>{discriminatesVat && <td>{p.vat && PRODUCT_VAT_LABEL[p.vat]}</td>}
                    <td>{p.activityCode ?? "—"}</td><td>{p.iibbActivityCode ?? "—"}</td>
                    {canEdit && <td><button type="button" className="btn btn-secondary" aria-label={`Editar ${p.name}`} onClick={() => { setError(""); setEditing(p); }}>Editar</button></td>}
                </tr>)}</tbody>
            </table></div>}
            {canEdit && editing === null && <div><button type="button" className="btn btn-secondary" onClick={() => { setError(""); setEditing("new"); }}>Agregar producto o servicio</button></div>}
            {editing !== null && <form key={current?.id ?? "new"} className="stack" onSubmit={save}>
                <label className="field"><span>Nombre</span><input className="input" name="name" required maxLength={200} defaultValue={current?.name} /></label>
                <label className="field"><span>Tipo</span><select className="input" name="kind" defaultValue={current?.kind ?? "SERVICE"}><option value="SERVICE">Servicio</option><option value="PRODUCT">Producto</option></select></label>
                {discriminatesVat && <label className="field"><span>IVA</span><select className="input" name="vat" defaultValue={current?.vat ?? "21"}>{PRODUCT_VAT.map((v) => <option key={v} value={v}>{PRODUCT_VAT_LABEL[v]}</option>)}</select></label>}
                {arca.length > 0 ? <ActivitySelect label="Actividad para IVA (ARCA)" name="activityCode" options={arca} value={current?.activityCode ?? undefined} /> : <p role="alert">La ficha del cliente no tiene actividades de ARCA. Cargalas antes de facturar.</p>}
                {iibb.length > 0 && <ActivitySelect label="Actividad para Ingresos Brutos" name="iibbActivityCode" options={iibb} value={current?.iibbActivityCode ?? undefined} />}
                {current && <label><input type="checkbox" name="active" defaultChecked={current.active} /> Disponible para facturar</label>}
                {error && <p role="alert" className="text-error">{error}</p>}
                <div style={{ display: "flex", gap: "var(--spacing-sm)" }}><button className="btn btn-primary" disabled={busy}>Guardar</button><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setEditing(null)}>Cancelar</button></div>
            </form>}
        </section>
    );
}

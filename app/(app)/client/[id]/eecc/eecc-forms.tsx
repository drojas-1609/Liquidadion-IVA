"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

/**
 * Formularios de la página de EECC (etapa E1): datos de la sociedad, registros
 * (socios, administradores, actas, capital, aportes y préstamos) y datos del
 * ejercicio. Cada formulario se arma con una lista de campos; el servidor
 * vuelve a validar todo.
 */

export type FieldType = "text" | "textarea" | "date" | "number" | "select" | "checkbox";
export interface Field {
    name: string; label: string; type: FieldType; options?: { value: string; label: string }[]; required?: boolean;
    placeholder?: string; width?: number; help?: string; defaultValue?: string | boolean;
}
export type Values = Record<string, string | boolean>;

export function toBody(fields: Field[], v: Values) {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
        const x = v[f.name];
        if (f.type === "checkbox") out[f.name] = x === true;
        // Los campos numéricos son de texto (el navegador no descarta lo que no entiende): un entero se manda como
        // número y cualquier otro texto tal cual, para que el servidor lo rechace con su mensaje en vez de borrarlo.
        else if (f.type === "number") { const t = typeof x === "string" ? x.trim() : typeof x === "number" ? String(x) : ""; out[f.name] = t === "" ? null : /^\d+$/.test(t) && Number.isSafeInteger(Number(t)) ? Number(t) : t; }
        else out[f.name] = x === undefined || x === "" ? null : x;
    }
    return out;
}

function useSender() {
    const router = useRouter();
    const [sending, setBusy] = useState(false);
    // La recarga de los datos guardados también cuenta como «ocupado»: así no se escribe en
    // un campo que el formulario va a reemplazar con lo que quedó en el servidor.
    const [refreshing, startTransition] = useTransition();
    const busy = sending || refreshing;
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    const inFlight = useRef(false);
    async function send(url: string, method: string, body?: unknown, okText = "Guardado."): Promise<boolean> {
        if (inFlight.current) return false;
        inFlight.current = true; setBusy(true); setMsg(null);
        try {
            const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setMsg({ ok: false, text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo guardar." }); return false; }
            setMsg({ ok: true, text: okText });
            startTransition(() => router.refresh());
            return true;
        } catch {
            setMsg({ ok: false, text: "No se pudo conectar con el servidor." });
            return false;
        } finally { inFlight.current = false; setBusy(false); }
    }
    return { busy, msg, send };
}

function Message({ msg }: { msg: { ok: boolean; text: string } | null }) {
    if (!msg) return null;
    return <p role={msg.ok ? "status" : "alert"} className="text-sm" style={{ color: msg.ok ? "var(--success, #15803d)" : "var(--danger, #dc2626)" }}>{msg.text}</p>;
}

function Inputs({ prefix, fields, values, set, disabled }: { prefix: string; fields: Field[]; values: Values; set: (n: string, v: string | boolean) => void; disabled: boolean }) {
    return (
        <div style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "flex-end" }}>
            {fields.map((f) => {
                const v = values[f.name];
                const id = `${prefix}-${f.name}`;
                let input;
                if (f.type === "checkbox") input = <input id={id} type="checkbox" disabled={disabled} checked={v === true} onChange={(e) => set(f.name, e.target.checked)} />;
                else if (f.type === "select") input = (
                    <select id={id} disabled={disabled} value={(v as string) ?? ""} onChange={(e) => set(f.name, e.target.value)}>
                        <option value="">—</option>
                        {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                );
                else if (f.type === "textarea") input = <textarea id={id} disabled={disabled} rows={3} value={(v as string) ?? ""} placeholder={f.placeholder} onChange={(e) => set(f.name, e.target.value)} style={{ width: f.width ?? 420 }} />;
                else input = <input id={id} disabled={disabled} type={f.type === "number" ? "text" : f.type} inputMode={f.type === "number" ? "numeric" : undefined} value={(v as string) ?? ""} placeholder={f.placeholder} onChange={(e) => set(f.name, e.target.value)} style={f.width ? { width: f.width } : undefined} />;
                return (
                    <label key={f.name} htmlFor={id} style={f.type === "checkbox" ? { display: "flex", gap: 6, alignItems: "center" } : undefined}>
                        {f.type === "checkbox" ? <>{input}{f.label}</> : <>{f.label}{f.required ? " *" : ""}<br />{input}</>}
                        {f.help && <><br /><span className="muted text-sm">{f.help}</span></>}
                    </label>
                );
            })}
        </div>
    );
}

/** Formulario de un solo registro (datos de la sociedad, datos del ejercicio). */
export function SingleForm(props: { formId: string; title: string; intro?: string; url: string; fields: Field[]; initial: Values; canEdit: boolean }) {
    const [values, setValues] = useState<Values>(props.initial);
    // Tras guardar, router.refresh() trae lo que quedó en el servidor: se vuelve a cargar en el formulario.
    const signature = JSON.stringify(props.initial);
    const [seen, setSeen] = useState(signature);
    if (signature !== seen) { setSeen(signature); setValues(props.initial); }
    const { busy, msg, send } = useSender();
    return (
        <section className="card">
            <h2 style={{ marginTop: 0 }}>{props.title}</h2>
            {props.intro && <p className="muted text-sm">{props.intro}</p>}
            <Inputs prefix={props.formId} fields={props.fields} values={values} set={(n, v) => setValues((s) => ({ ...s, [n]: v }))} disabled={!props.canEdit || busy} />
            {props.canEdit && <p><button type="button" className="btn btn-primary" disabled={busy} onClick={() => send(props.url, "PUT", toBody(props.fields, values))}>{busy ? "Guardando…" : "Guardar"}</button></p>}
            <Message msg={msg} />
        </section>
    );
}

export interface Column { label: string; field: string; options?: { value: string; label: string }[]; bool?: boolean }

function cell(c: Column, r: Values): string {
    const v = r[c.field];
    if (c.bool) return v === true ? "Sí" : "No";
    if (v === null || v === undefined || v === "") return "—";
    if (c.options) return c.options.find((o) => o.value === v)?.label ?? String(v);
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split("-").reverse().join("/");
    return String(v);
}

/** ¿El formulario abierto tiene cambios sin guardar respecto de los valores con que se abrió? */
export function hasUnsavedChanges(editing: { values: Values; initial: Values } | null): boolean {
    return !!editing && JSON.stringify(editing.values) !== JSON.stringify(editing.initial);
}

/** Lista de registros con alta, modificación y baja. */
export function RecordList(props: {
    formId: string; title: string; intro?: string; baseUrl: string; fields: Field[]; columns: Column[];
    rows: (Values & { id: string })[]; canEdit: boolean; empty: string; allowDelete?: boolean;
}) {
    const blank: Values = Object.fromEntries(props.fields.map((f) => [f.name, f.defaultValue ?? (f.type === "checkbox" ? false : "")]));
    const [editing, setEditing] = useState<{ id: string | null; values: Values; initial: Values } | null>(null);
    // Abrir otro registro (o uno nuevo) con cambios sin guardar pide confirmación antes de descartarlos.
    const open = (id: string | null, values: Values) => {
        if (hasUnsavedChanges(editing) && !window.confirm("Hay cambios sin guardar en el registro abierto. ¿Descartarlos?")) return;
        setEditing({ id, values, initial: values });
    };
    const { busy, msg, send } = useSender();
    async function save() {
        if (!editing) return;
        const ok = editing.id
            ? await send(`${props.baseUrl}/${encodeURIComponent(editing.id)}`, "PUT", toBody(props.fields, editing.values))
            : await send(props.baseUrl, "POST", toBody(props.fields, editing.values), "Agregado.");
        if (ok) setEditing(null);
    }
    async function remove(id: string) {
        if (!window.confirm("¿Borrar este registro?")) return;
        const ok = await send(`${props.baseUrl}/${encodeURIComponent(id)}`, "DELETE", undefined, "Borrado.");
        if (ok) setEditing((e) => (e?.id === id ? null : e));
    }
    const asValues = (r: Values): Values => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? "" : v]));
    return (
        <section className="card">
            <h2 style={{ marginTop: 0 }}>{props.title}</h2>
            {props.intro && <p className="muted text-sm">{props.intro}</p>}
            {props.rows.length === 0 ? <p className="muted">{props.empty}</p> : (
                <table className="table">
                    <thead><tr>{props.columns.map((c) => <th key={c.label}>{c.label}</th>)}{props.canEdit && <th><span className="sr-only">Acciones</span></th>}</tr></thead>
                    <tbody>
                        {props.rows.map((r) => (
                            <tr key={r.id}>
                                {props.columns.map((c) => <td key={c.label}>{cell(c, r)}</td>)}
                                {props.canEdit && (
                                    <td style={{ whiteSpace: "nowrap" }}>
                                        <button type="button" className="btn btn-link" disabled={busy} onClick={() => open(r.id, { ...blank, ...asValues(r) })}>Editar</button>
                                        {props.allowDelete !== false && <button type="button" className="btn btn-link" disabled={busy} onClick={() => remove(r.id)}>Borrar</button>}
                                    </td>
                                )}
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {props.canEdit && !editing && <p><button type="button" className="btn btn-secondary" onClick={() => open(null, blank)}>Agregar</button></p>}
            {editing && (
                <div style={{ borderTop: "1px solid var(--border, #e5e7eb)", paddingTop: "var(--spacing-md)" }}>
                    <Inputs prefix={props.formId} fields={props.fields} values={editing.values} set={(n, v) => setEditing((s) => s && { ...s, values: { ...s.values, [n]: v } })} disabled={busy} />
                    <p style={{ display: "flex", gap: 8 }}>
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>{busy ? "Guardando…" : editing.id ? "Guardar cambios" : "Agregar"}</button>
                        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setEditing(null)}>Cancelar</button>
                    </p>
                </div>
            )}
            <Message msg={msg} />
        </section>
    );
}

"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
    ANNEXES, CASH_FLOW_CLASSES, CASH_FLOW_LABEL, EXPENSE_DESTINATIONS, EXPENSE_DESTINATION_LABEL, EXPENSE_FUNCTIONS, EXPENSE_FUNCTION_LABEL,
    EXPENSE_NATURES, EXPENSE_NATURE_LABEL, RESOURCE_TYPES, RESOURCE_TYPE_LABEL, TERM_CLASSES, TERM_CLASS_LABEL,
    annexLabel, erGroupLabel, erGroupsFor, espGroupLabel, espGroupsFor, type EeccAttributes,
} from "@/lib/eecc/catalog";
import { missingAttributes, validateAttributes } from "@/lib/eecc/attributes";

export interface AccountRow { id: string; code: string; name: string; active: boolean; attributes: EeccAttributes; partnerId: string | null }
export interface PartnerOption { id: string; fullName: string }

type Key = keyof EeccAttributes;
type Select = { key: Key; label: string; list: readonly string[]; labels: Record<string, string> };
const labelsOf = <T extends string>(list: readonly T[], f: (v: T) => string) => Object.fromEntries(list.map((v) => [v, f(v)])) as Record<string, string>;

/**
 * Desplegables según el modelo de la entidad: CENCyA 27 (con fines de lucro) o
 * CENCyA 28 (sin fines de lucro: rubros y leyendas propios, tipo de recurso y
 * destino del gasto, Anexo VIII en lugar del IV).
 */
export function selectsFor(nonProfit: boolean): Select[] {
    const esp = espGroupsFor(nonProfit), er = erGroupsFor(nonProfit), annexNo = nonProfit ? "Anexo VIII" : "Anexo IV";
    return [
        { key: "espGroup", label: "Rubro", list: esp, labels: labelsOf(esp, (g) => espGroupLabel(g, nonProfit)) },
        { key: "termClass", label: "Plazo", list: TERM_CLASSES, labels: TERM_CLASS_LABEL },
        { key: "erGroup", label: nonProfit ? "Renglón del ERG" : "Renglón del ER", list: er, labels: labelsOf(er, (g) => erGroupLabel(g, nonProfit)) },
        ...(nonProfit ? [
            { key: "resourceType" as Key, label: "Tipo de recurso", list: RESOURCE_TYPES, labels: RESOURCE_TYPE_LABEL },
            { key: "expenseDestination" as Key, label: "Destino del gasto", list: EXPENSE_DESTINATIONS, labels: EXPENSE_DESTINATION_LABEL },
        ] : []),
        { key: "expenseFunction", label: `Función (${annexNo})`, list: EXPENSE_FUNCTIONS, labels: EXPENSE_FUNCTION_LABEL },
        { key: "expenseNature", label: `Naturaleza (${annexNo})`, list: EXPENSE_NATURES, labels: EXPENSE_NATURE_LABEL },
        { key: "annex", label: "Anexo", list: ANNEXES, labels: labelsOf(ANNEXES, (a) => annexLabel(a, nonProfit)) },
        { key: "cashFlow", label: "Flujo de efectivo", list: CASH_FLOW_CLASSES, labels: CASH_FLOW_LABEL },
    ];
}

/** Atributos de partida de una cuenta: lo editado, lo leído al montar o, si llegó después, lo del servidor. */
export function baseline(id: string, rows: Map<string, EeccAttributes>, initial: Map<string, EeccAttributes>, accounts: Pick<AccountRow, "id" | "attributes">[]): EeccAttributes {
    return rows.get(id) ?? initial.get(id) ?? accounts.find((a) => a.id === id)!.attributes;
}

/** Cuentas con cambios sin guardar; una cuenta que llegó después de montar se compara con sus atributos del servidor. */
export function changedAccounts<A extends Pick<AccountRow, "id" | "attributes">>(accounts: A[], rows: Map<string, EeccAttributes>, initial: Map<string, EeccAttributes>): A[] {
    return accounts.filter((a) => JSON.stringify(rows.get(a.id) ?? a.attributes) !== JSON.stringify(initial.get(a.id) ?? a.attributes));
}

/** Mensaje tras guardar (PUT) o aplicar la sugerencia (POST); `n` es la cantidad que informa el servidor. */
export function resultMessage(method: "PUT" | "POST", n: unknown): string {
    if (method === "POST") {
        if (n === 0) return "No había cuentas sin rubro con sugerencia; no se cambió nada.";
        return typeof n === "number" ? `Se completaron ${n} cuentas con la sugerencia. Revisalas.` : "Se completaron las cuentas con la sugerencia. Revisalas.";
    }
    return typeof n === "number" ? `Se guardaron ${n} cuentas.` : "Cambios guardados.";
}

/** Editor de los atributos EECC de las cuentas imputables (rubro, plazo, monetaria, ER, Anexo IV, anexo, flujo, parte relacionada). */
export function AttributesEditor(props: { clientId: string; accounts: AccountRow[]; partners: PartnerOption[]; canEdit: boolean; nonProfit: boolean }) {
    const router = useRouter();
    const SELECTS = useMemo(() => selectsFor(props.nonProfit), [props.nonProfit]);
    const entity = { nonProfit: props.nonProfit };
    const initial = useMemo(() => new Map(props.accounts.map((a) => [a.id, a.attributes])), [props.accounts]);
    const [rows, setRows] = useState(() => new Map(initial));
    // Socio vinculado (Anexo V): sólo las cuentas tocadas; el resto conserva el del servidor.
    const [links, setLinks] = useState(() => new Map<string, string | null>());
    const [onlyMissing, setOnlyMissing] = useState(false);
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    const inFlight = useRef(false);
    const url = `/api/clients/${encodeURIComponent(props.clientId)}/eecc/chart-attributes`;
    const linkOf = (a: AccountRow) => ((rows.get(a.id) ?? a.attributes).relatedParty ? (links.has(a.id) ? links.get(a.id)! : a.partnerId) : null);
    const linkChanged = (a: AccountRow) => linkOf(a) !== a.partnerId;
    const changedAttrs = changedAccounts(props.accounts, rows, initial);
    const changed = props.accounts.filter((a) => changedAttrs.includes(a) || linkChanged(a));
    // Una cuenta que no estaba al montar usa sus atributos del servidor como punto de partida.
    const set = (id: string, key: Key, value: unknown) => setRows((m) => new Map(m).set(id, { ...baseline(id, m, initial, props.accounts), [key]: value }));

    async function call(method: "PUT" | "POST", body?: unknown) {
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true); setMsg(null);
        try {
            const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setMsg({ ok: false, text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo guardar." }); return; }
            const n = method === "POST" ? j?.applied : j?.saved;
            setMsg({ ok: true, text: resultMessage(method, n) });
            router.refresh();
        } catch {
            setMsg({ ok: false, text: "No se pudo conectar con el servidor." });
        } finally { inFlight.current = false; setBusy(false); }
    }
    function save() {
        for (const a of changed) {
            const r = validateAttributes(rows.get(a.id) ?? a.attributes, entity);
            if (!r.ok) { setMsg({ ok: false, text: `Cuenta ${a.code}: ${r.error}` }); return; }
        }
        call("PUT", { items: changed.map((a) => ({ accountId: a.id, attributes: rows.get(a.id) ?? a.attributes, base: initial.get(a.id) ?? a.attributes, partnerId: linkOf(a), basePartnerId: a.partnerId })) });
    }
    // Faltantes de la cuenta, incluido un rubro o renglón de otro modelo (la entidad cambió de tipo).
    const missOf = (v: EeccAttributes) => { const c = validateAttributes(v, entity); return c.ok ? missingAttributes(v, props.nonProfit) : [c.error]; };
    const visible = props.accounts.filter((a) => !onlyMissing || missOf(rows.get(a.id) ?? a.attributes).length > 0);
    const pending = props.accounts.filter((a) => missOf(rows.get(a.id) ?? a.attributes).length > 0).length;

    return (
        <section className="card">
            <p className="text-sm">
                {pending === 0 ? "Todas las cuentas imputables tienen sus atributos completos." : `${pending} de ${props.accounts.length} cuentas imputables tienen atributos sin completar.`}
                {" "}<label style={{ marginLeft: 12 }}><input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} /> Ver sólo las incompletas</label>
            </p>
            {props.canEdit && (
                <p style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-secondary" disabled={busy || changed.length > 0} onClick={() => call("POST")} title={changed.length > 0 ? "Guardá o descartá los cambios primero" : undefined}>Completar las cuentas sin rubro con la sugerencia</button>
                    <button type="button" className="btn btn-primary" disabled={busy || changed.length === 0} onClick={save}>{busy ? "Guardando…" : `Guardar cambios (${changed.length})`}</button>
                    {changed.length > 0 && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setRows(new Map(initial)); setLinks(new Map()); }}>Descartar</button>}
                </p>
            )}
            {msg && <p role={msg.ok ? "status" : "alert"} className="text-sm" style={{ color: msg.ok ? "var(--success, #15803d)" : "var(--danger, #dc2626)" }}>{msg.text}</p>}
            <div style={{ overflowX: "auto" }}>
                <table className="table text-sm">
                    <thead>
                        <tr><th>Cuenta</th>{SELECTS.slice(0, 2).map((s) => <th key={s.key}>{s.label}</th>)}<th>Monetaria</th>{SELECTS.slice(2).map((s) => <th key={s.key}>{s.label}</th>)}<th>Parte relac.</th><th>Socio (Anexo V)</th><th>Falta</th></tr>
                    </thead>
                    <tbody>
                        {visible.map((a) => {
                            const v = rows.get(a.id) ?? a.attributes;
                            const miss = missOf(v);
                            const sel = (s: (typeof SELECTS)[number]) => (
                                <td key={s.key}>
                                    <select aria-label={`${s.label} de ${a.code}`} disabled={!props.canEdit || busy} value={(v[s.key] as string | null) ?? ""} onChange={(e) => set(a.id, s.key, e.target.value === "" ? null : e.target.value)}>
                                        <option value="">—</option>
                                        {/* Un valor guardado que ya no es del modelo de la entidad se muestra para poder cambiarlo. */}
                                        {v[s.key] && !s.list.includes(v[s.key] as string) && <option value={v[s.key] as string}>{String(v[s.key])} (no corresponde)</option>}
                                        {s.list.map((o) => <option key={o} value={o}>{s.labels[o]}</option>)}
                                    </select>
                                </td>
                            );
                            return (
                                <tr key={a.id} style={a.active ? undefined : { opacity: 0.6 }}>
                                    <td style={{ whiteSpace: "nowrap" }}>{a.code} {a.name}</td>
                                    {SELECTS.slice(0, 2).map(sel)}
                                    <td>
                                        <select aria-label={`Monetaria de ${a.code}`} disabled={!props.canEdit || busy} value={v.monetary === null ? "" : v.monetary ? "1" : "0"} onChange={(e) => set(a.id, "monetary", e.target.value === "" ? null : e.target.value === "1")}>
                                            <option value="">—</option><option value="1">Sí</option><option value="0">No</option>
                                        </select>
                                    </td>
                                    {SELECTS.slice(2).map(sel)}
                                    <td><input type="checkbox" aria-label={`Parte relacionada de ${a.code}`} disabled={!props.canEdit || busy} checked={v.relatedParty} onChange={(e) => set(a.id, "relatedParty", e.target.checked)} /></td>
                                    <td>
                                        {!v.relatedParty ? <span className="muted">—</span> : props.partners.length === 0 ? <span className="muted">Cargá los socios en los datos de la sociedad</span> : (
                                            <select aria-label={`Socio de ${a.code}`} disabled={!props.canEdit || busy} value={linkOf(a) ?? ""} onChange={(e) => setLinks((m) => new Map(m).set(a.id, e.target.value === "" ? null : e.target.value))}>
                                                <option value="">— sin vincular —</option>
                                                {props.partners.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
                                            </select>
                                        )}
                                    </td>
                                    <td className="muted">{miss.join(", ") || "—"}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </section>
    );
}

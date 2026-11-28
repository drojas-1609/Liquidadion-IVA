"use client";

import { Fragment, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { requestCuitLookup } from "@/lib/arca-lookup-client";
import { lookupCuitFrom } from "@/lib/invoice-counterparty-lookup";
import { provinceFromArcaName, WITHHOLDING_FIELDS, type WithholdingsData } from "@/lib/counterparty-input";
import type { CounterpartyProfileView } from "@/lib/counterparty-profile";

type Opt = { code: string | number; label: string };
type Result = { updatedAt: string; renamed: number; conditionSet: number; conditionSkipped: number; closedPeriodsSkipped: number };

const GRID = { display: "grid", gridTemplateColumns: "minmax(160px, 220px) 1fr", gap: "var(--spacing-sm) var(--spacing-md)", alignItems: "center" } as const;

/**
 * Ficha completa de un proveedor o cliente (módulo Comprobantes). Datos de la
 * contraparte con consulta a ARCA; cuentas; prestador de IIBB (proveedores con
 * CUIT) y datos de percepción/retenciones. Al guardar puede corregir sus
 * comprobantes de los períodos abiertos. No es optimista.
 */
export function CounterpartyForm(props: {
    clientId: string;
    view: CounterpartyProfileView;
    documentTypes: Opt[];
    conditions: Opt[];
    provinces: Opt[];
    activities: Opt[];
    accounts: Opt[];
    canEdit: boolean;
}) {
    const { clientId, view, canEdit } = props;
    const router = useRouter();
    const providers = view.category === "PURCHASES";
    const [f, setF] = useState({
        docType: view.docType === null ? "80" : String(view.docType), docNumber: view.docNumber, name: view.name,
        vatConditionCode: view.vatConditionCode === null ? "" : String(view.vatConditionCode), address: view.address, province: view.province,
        locality: view.locality, phone: view.phone, email: view.email, dueDays: view.dueDays, contraAccountCode: view.contraAccountCode,
        purchaseAccount: view.purchaseAccount,
    });
    const [w, setW] = useState<WithholdingsData>(view.withholdings);
    const [iibbOn, setIibbOn] = useState(view.iibb !== null);
    const [iibbActivity, setIibbActivity] = useState(view.iibb?.activityCode ?? "");
    const [iibbMode, setIibbMode] = useState<"SINGLE" | "MANUAL">(view.iibb?.mode === "MANUAL" ? "MANUAL" : "SINGLE");
    const iibbByRate = view.iibb?.mode === "BY_VAT_RATE";
    const [apply, setApply] = useState(true);
    const [arca, setArca] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<{ field?: string; message: string } | null>(null);
    const [done, setDone] = useState<Result | null>(null);
    const [token, setToken] = useState(view.updatedAt);
    const inFlight = useRef(false);
    const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setDone(null); };
    const docLocked = view.docType !== null && view.docNumber !== "";
    const cuit = lookupCuitFrom(Number(f.docType), f.docNumber);
    const supplierCuit = providers && cuit !== null;

    async function consultArca() {
        if (!cuit) return;
        setArca("Consultando ARCA…");
        const out = await requestCuitLookup(f.docNumber);
        if (out.status !== "FOUND") { setArca(out.status === "NOT_FOUND" ? "ARCA no informa una persona con ese CUIT." : out.message); return; }
        const p = out.person, a = p.fiscalAddress;
        setF((prev) => ({
            ...prev,
            name: p.name ?? prev.name,
            address: a?.street ?? prev.address,
            locality: a?.locality ?? prev.locality,
            province: provinceFromArcaName(a?.provinceName ?? null) ?? prev.province,
        }));
        const taxes = p.taxes.map((t) => t.description).join(", ");
        setArca(`Datos de ARCA aplicados (nombre y domicilio fiscal). Impuestos inscriptos: ${taxes || "no informa"}. Elegí la condición frente al IVA.`);
    }

    async function save() {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setError(null);
        try {
            const body: Record<string, unknown> = {
                category: view.category, docType: Number(f.docType), docNumber: f.docNumber.replace(/[-.\s]/g, ""), name: f.name,
                vatConditionCode: f.vatConditionCode === "" ? null : Number(f.vatConditionCode), address: f.address, province: f.province || null,
                locality: f.locality, phone: f.phone, email: f.email, dueDays: f.dueDays.trim() === "" ? null : Number(f.dueDays),
                contraAccountCode: f.contraAccountCode || null, withholdings: w, applyToInvoices: apply, expectedUpdatedAt: token,
            };
            if (supplierCuit) {
                body.purchaseAccount = f.purchaseAccount;
                if (!iibbByRate) body.iibb = iibbOn ? { activityCode: iibbActivity, mode: iibbMode } : null;
            }
            const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/counterparties`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
            const json = (await res.json().catch(() => null)) as (Result & { field?: string; error?: { message?: string } }) | null;
            if (!res.ok) {
                setError({ field: json?.field, message: typeof json?.error?.message === "string" && res.status < 500 ? json.error.message : "No se pudo guardar. Probá de nuevo." });
                return;
            }
            setDone(json);
            if (json) setToken(json.updatedAt);
            if (!docLocked) {
                router.replace(`/client/${clientId}/contrapartes/ficha?${new URLSearchParams({ tipo: providers ? "proveedores" : "clientes", docType: f.docType, doc: f.docNumber.replace(/[-.\s]/g, "") })}`);
            }
            router.refresh();
        } catch {
            setError({ message: "No se pudo conectar con el servidor. Probá de nuevo." });
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    const dis = busy || !canEdit;
    const field = (id: string, label: string, el: React.ReactNode) => (<Fragment key={id}><label htmlFor={id}>{label}</label><div>{el}</div></Fragment>);

    return (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))", gap: "var(--spacing-lg)" }}>
            <section className="card" aria-labelledby="cp-datos">
                <h2 id="cp-datos">Datos</h2>
                <div style={GRID}>
                    {field("cp-doctype", "Tipo de documento *", (
                        <select id="cp-doctype" value={f.docType} onChange={set("docType")} disabled={dis || docLocked}>
                            {props.documentTypes.map((d) => <option key={d.code} value={d.code}>{d.label}</option>)}
                        </select>
                    ))}
                    {field("cp-docnumber", "Número *", (
                        <div style={{ display: "flex", gap: "var(--spacing-xs)" }}>
                            <input id="cp-docnumber" value={f.docNumber} onChange={set("docNumber")} disabled={dis || docLocked} maxLength={20} style={{ flex: 1 }} />
                            {cuit && <button type="button" className="btn btn-secondary" disabled={dis} onClick={consultArca}>ARCA</button>}
                        </div>
                    ))}
                    {field("cp-name", "Nombre *", <input id="cp-name" value={f.name} onChange={set("name")} disabled={dis} maxLength={200} style={{ width: "100%" }} />)}
                    {field("cp-cond", "Condición IVA", (
                        <select id="cp-cond" value={f.vatConditionCode} onChange={set("vatConditionCode")} disabled={dis}>
                            <option value="">Sin informar</option>
                            {props.conditions.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                        </select>
                    ))}
                    {field("cp-addr", "Dirección", <input id="cp-addr" value={f.address} onChange={set("address")} disabled={dis} maxLength={200} style={{ width: "100%" }} />)}
                    {field("cp-prov", "Provincia", (
                        <select id="cp-prov" value={f.province} onChange={set("province")} disabled={dis}>
                            <option value="">Sin informar</option>
                            {props.provinces.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
                        </select>
                    ))}
                    {field("cp-loc", "Localidad", <input id="cp-loc" value={f.locality} onChange={set("locality")} disabled={dis} maxLength={100} style={{ width: "100%" }} />)}
                    {field("cp-tel", "Teléfono", <input id="cp-tel" value={f.phone} onChange={set("phone")} disabled={dis} maxLength={50} style={{ width: "100%" }} />)}
                    {field("cp-mail", "E-mail", <input id="cp-mail" type="email" value={f.email} onChange={set("email")} disabled={dis} maxLength={200} style={{ width: "100%" }} />)}
                    {field("cp-due", "Vto. comprobante (días)", <input id="cp-due" inputMode="numeric" value={f.dueDays} onChange={set("dueDays")} disabled={dis} style={{ width: 100 }} />)}
                </div>
                {arca && <p role="status" className="text-sm" style={{ marginTop: "var(--spacing-sm)" }}>{arca}</p>}
            </section>

            <section className="card" aria-labelledby="cp-otras">
                <h2 id="cp-otras">Otras opciones</h2>
                <div style={GRID}>
                    {providers && field("cp-pacc", "Cuenta de compras (importación)", supplierCuit
                        ? <input id="cp-pacc" value={f.purchaseAccount} onChange={set("purchaseAccount")} disabled={dis} maxLength={120} placeholder="Por ejemplo: Gastos bancarios" style={{ width: "100%" }} />
                        : <span className="muted text-sm">Sólo para proveedores con CUIT.</span>)}
                    {field("cp-cacc", "Cuenta contable (contrapartida)", props.accounts.length > 0 ? (
                        <select id="cp-cacc" value={f.contraAccountCode} onChange={set("contraAccountCode")} disabled={dis}>
                            <option value="">Sin asignar</option>
                            {props.accounts.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                        </select>
                    ) : <span className="muted text-sm">El cliente no tiene plan de cuentas cargado.</span>)}
                </div>

                {providers && (
                    <>
                        <h3 style={{ marginTop: "var(--spacing-lg)" }}>IIBB · base por diferencia</h3>
                        {!supplierCuit ? <p className="muted text-sm">Sólo para proveedores con CUIT.</p> : iibbByRate ? (
                            <p className="text-sm">Este prestador reparte por alícuota de IVA: se edita en el <Link href={`/client/${clientId}/edit`}>perfil del cliente</Link>.</p>
                        ) : (
                            <div className="stack-sm">
                                <label className="check"><input type="checkbox" checked={iibbOn} disabled={dis} onChange={(e) => setIibbOn(e.target.checked)} /> Es prestador: sus compras restan de la base de IIBB</label>
                                {iibbOn && (
                                    <div style={GRID}>
                                        {field("cp-iact", "Actividad", (
                                            <select id="cp-iact" value={iibbActivity} onChange={(e) => setIibbActivity(e.target.value)} disabled={dis}>
                                                <option value="">No resta de ninguna base</option>
                                                {props.activities.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                                            </select>
                                        ))}
                                        {field("cp-imode", "Reparto", (
                                            <select id="cp-imode" value={iibbMode} onChange={(e) => setIibbMode(e.target.value as "SINGLE" | "MANUAL")} disabled={dis}>
                                                <option value="SINGLE">Todo a esa actividad</option>
                                                <option value="MANUAL">Manual en cada factura</option>
                                            </select>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </>
                )}

                <h3 style={{ marginTop: "var(--spacing-lg)" }}>Percepción y retenciones</h3>
                <p className="muted text-sm">Se guardan como dato; no cambian la liquidación.</p>
                <div style={GRID}>
                    {(Object.entries(WITHHOLDING_FIELDS) as [keyof WithholdingsData, string][]).map(([k, label]) =>
                        field(`cp-w-${k}`, label, <input id={`cp-w-${k}`} value={w[k] ?? ""} maxLength={100} disabled={dis} onChange={(e) => setW({ ...w, [k]: e.target.value })} style={{ width: "100%" }} />))}
                </div>
            </section>

            {canEdit && (
                <div style={{ gridColumn: "1 / -1" }} className="stack-sm">
                    {view.invoices > 0 && <label className="check"><input type="checkbox" checked={apply} disabled={busy} onChange={(e) => setApply(e.target.checked)} /> Corregir también sus comprobantes de los períodos abiertos (nombre y condición)</label>}
                    <div style={{ display: "flex", gap: "var(--spacing-sm)" }}>
                        <button type="button" className="btn btn-primary" disabled={busy || f.name.trim() === "" || f.docNumber.trim() === ""} onClick={save}>{busy ? "Guardando…" : "Guardar"}</button>
                        <Link className="btn btn-secondary" href={`/client/${clientId}/contrapartes?tipo=${providers ? "proveedores" : "clientes"}`}>Volver</Link>
                    </div>
                    {error && <p role="alert" style={{ color: "var(--error)" }}>{error.message}{error.field ? ` (${error.field})` : ""}</p>}
                    {done && <p role="status">Guardado. Nombre corregido en {done.renamed} comprobante(s){done.conditionSet > 0 ? `; condición actualizada en ${done.conditionSet}` : ""}{done.conditionSkipped > 0 ? `; ${done.conditionSkipped} no admiten esa condición y quedaron igual` : ""}{done.closedPeriodsSkipped > 0 ? `; ${done.closedPeriodsSkipped} período(s) cerrado(s) sin cambios` : ""}.</p>}
                </div>
            )}
        </div>
    );
}

"use client";

import { useState } from "react";
import { requestCuitLookup } from "@/lib/arca-lookup-client";
import { VAT_REDUCTION_MIN_YEAR, VAT_REDUCTION_PERCENTS, vatReductionEvidence, vatReductionPercent } from "@/lib/vat-reduction";

/** Reducción de IVA por dejar el Monotributo: ARCA informa si está otorgada; el primer año lo confirma el usuario. */
export function VatReductionPanel({ clientId, cuit, firstYear, currentYear }: { clientId: string; cuit: string; firstYear: number | null; currentYear: number }) {
    const [saved, setSaved] = useState(firstYear);
    const [year, setYear] = useState(firstYear === null ? "" : String(firstYear));
    const [evidence, setEvidence] = useState<ReturnType<typeof vatReductionEvidence> | null>(null);
    const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const selected = year === "" ? null : Number(year);
    const years = [...new Set([...Array.from({ length: currentYear + 2 - VAT_REDUCTION_MIN_YEAR }, (_, i) => currentYear + 1 - i), ...(saved === null ? [] : [saved])])];

    async function consult() {
        setBusy(true);
        setMessage(null);
        const r = await requestCuitLookup(cuit);
        if (r.status === "FOUND") {
            const found = vatReductionEvidence(r.person);
            setEvidence(found);
            if (saved === null && found.characterized && found.suggestedYear !== null) setYear(String(found.suggestedYear));
        } else setMessage({ error: true, text: r.status === "NOT_FOUND" ? "ARCA no encontró este CUIT." : r.message });
        setBusy(false);
    }

    async function save() {
        setBusy(true);
        setMessage(null);
        const response = await fetch(`/api/clients/${encodeURIComponent(clientId)}/vat-reduction`, {
            method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ firstYear: selected }),
        }).catch(() => null);
        if (response?.ok) {
            setSaved(selected);
            setMessage({ error: false, text: "Guardado. Se aplica a los períodos abiertos; los cerrados no cambian." });
        } else {
            const body = await response?.json().catch(() => null);
            setMessage({ error: true, text: body?.error?.message ?? "No se pudo guardar. Volvé a intentar." });
        }
        setBusy(false);
    }

    return (
        <div className="container" style={{ maxWidth: "760px" }}>
        <section className="card" aria-labelledby="vat-reduction-title" style={{ display: "flex", flexDirection: "column", gap: "var(--spacing-md)" }}>
            <h2 id="vat-reduction-title">Reducción de IVA por dejar el Monotributo</h2>
            <p className="constancia-hint">
                Ley 27.618, art. 12. Reduce el débito menos el crédito de cada mes: {VAT_REDUCTION_PERCENTS.map((p, i) => `${p} % el ${["primer", "segundo", "tercer"][i]} año`).join(", ")}. Empieza en enero del año siguiente a la baja del Monotributo.
            </p>
            <div className="constancia-actions">
                <button type="button" className="btn btn-secondary" onClick={consult} disabled={busy}>Consultar en ARCA</button>
            </div>
            {evidence && (
                <div role="status" className="constancia-summary">
                    <p><strong>{evidence.characterized
                        ? `ARCA informa la caracterización 519, que otorga el beneficio${evidence.characterizedSince ? ` (período ${evidence.characterizedSince})` : ""}.`
                        : "La consulta no trajo la caracterización 519. Eso no descarta el beneficio: verificalo en IVA Simple."}</strong></p>
                    <p className="constancia-hint">Alta en IVA: {evidence.vatSince ?? "sin informar"} · Alta en Autónomos: {evidence.selfEmployedSince ?? "sin informar"}</p>
                    <p className="constancia-hint">Caracterizaciones recibidas: {evidence.characterizations.join(" · ") || "ninguna"}</p>
                    {evidence.suggestedYear !== null && (evidence.characterized
                        ? <p>Primer año sugerido: <strong>{evidence.suggestedYear}</strong>. Verificalo antes de guardar.</p>
                        : currentYear <= evidence.suggestedYear + VAT_REDUCTION_PERCENTS.length - 1 && <p>Por la fecha de alta, si dejó el Monotributo y pidió el beneficio, el primer año sería <strong>{evidence.suggestedYear}</strong>.</p>)}
                    {evidence.characterized && evidence.suggestedYear === null && <p>{evidence.conflict ? "Las altas en IVA y Autónomos son de años distintos." : "No alcanza para sugerir el año."} Elegilo según la fecha de baja del Monotributo.</p>}
                </div>
            )}
            <p className="constancia-hint">Para confirmarlo: en IVA Simple, el renglón «Reducción del saldo técnico» trae importe. También en Sistema Registral → Registro Único Tributario → Caracterizaciones.</p>
            <div className="form-group">
                <label htmlFor="vat-reduction-year">Primer año del beneficio</label>
                <select id="vat-reduction-year" value={year} onChange={(e) => setYear(e.target.value)} disabled={busy}>
                    <option value="">No aplica</option>
                    {years.map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
            </div>
            {selected !== null && <p className="constancia-hint">En {currentYear} corresponde {vatReductionPercent(selected, currentYear)} %. Último año: {selected + VAT_REDUCTION_PERCENTS.length - 1}.</p>}
            <button type="button" className="btn btn-primary" onClick={save} disabled={busy || selected === saved}>Guardar beneficio</button>
            {message && <p role={message.error ? "alert" : "status"} className={message.error ? "text-error" : undefined}>{message.text}</p>}
        </section>
        </div>
    );
}

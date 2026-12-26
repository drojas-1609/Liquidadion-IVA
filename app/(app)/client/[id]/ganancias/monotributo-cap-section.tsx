"use client";

import { useColumnFilters } from "@/app/(app)/_components/column-filters";
import { formatMoney } from "@/lib/format";
import type { MonotributoCap } from "@/lib/income-tax/monotributo-cap";
import { CAP_CHOICE, CAP_STATUS, type CapChoice, type CapChoices } from "@/lib/income-tax/monotributo-cap-types";

const pesos = (v: string) => `$ ${formatMoney(v)}`;

/** Compras a monotributistas y su tope, en personas humanas y sociedades. */
export function MonotributoCapSection({ cap, choices, disabled, onChange, children }: { cap: MonotributoCap; choices: CapChoices; disabled: boolean; onChange: (next: CapChoices) => void; children?: React.ReactNode }) {
    const f = useColumnFilters(cap.suppliers, [
        { key: "name", label: "Proveedor", text: (s) => `${s.name} ${s.key.split("|")[1] ?? ""}` },
        { key: "amount", label: "Comprado", kind: "amount", text: (s) => pesos(s.amount) },
        { key: "operations", label: "Facturas", kind: "options", text: (s) => String(s.operations) },
        { key: "status", label: "Situación", kind: "options", text: (s) => CAP_STATUS[s.status] },
        { key: "excess", label: "No se deduce", kind: "amount", text: (s) => pesos(s.excess) },
        { key: "choice", label: "Qué vende", kind: "options", text: (s) => (choices[s.key] ? CAP_CHOICE[choices[s.key]] : "Automático") },
    ]);
    if (cap.suppliers.length === 0) return null;
    const set = (key: string, v: string) => { const next = { ...choices }; if (v) next[key] = v as CapChoice; else delete next[key]; onChange(next); };
    const has = (status: keyof typeof CAP_STATUS) => cap.suppliers.some((s) => s.status === status);
    return (
        <section className="card stack">
            <h2>Compras a monotributistas</h2>
            <p>Se deducen hasta {pesos(cap.one)} por proveedor (2 %) y {pesos(cap.all)} entre todos (8 %), sobre compras por {pesos(cap.base)}. Lo que sobra no pasa al año siguiente. No tienen tope los recurrentes: más de 23 facturas de bienes, o más de 9 de servicios o alquileres.</p>
            {Number(cap.excess) !== 0 && <p><strong>No se deducen {pesos(cap.excess)}.</strong></p>}
            <ul>
                {has("PENDING") && <li>Hay proveedores con entre 10 y 23 facturas: indicá si venden bienes o servicios. Con servicios o alquileres no tienen tope.</li>}
                {has("PROMOTED") && <li>Hay trabajadores independientes promovidos: lo que se les compra no se deduce, aunque sean recurrentes. Si alguno ya pasó al monotributo general, actualizá su ficha.</li>}
                {Number(cap.capitalGoods) !== 0 && <li>Hay {pesos(cap.capitalGoods)} en bienes de uso comprados a monotributistas: la app no recorta su amortización. Revisá si corresponde.</li>}
                <li>Se reconocen por la factura C, y las fichas con «IVA Sujeto Exento» quedan sin tope. Los importes salen de lo último guardado.</li>
            </ul>
            {children}
            {f.bar()}
            <div style={{ overflowX: "auto", maxHeight: "32rem" }}>
                <table className="table table-cards">
                    <thead><tr><th>{f.head("name")}</th><th className="num">{f.head("amount", "right")}</th><th className="num">{f.head("operations", "right")}</th><th>{f.head("status")}</th><th className="num">{f.head("excess", "right")}</th><th>{f.head("choice")}</th></tr></thead>
                    <tbody>
                        {f.rows.length === 0 && <tr><td colSpan={6}>Ninguna fila cumple los filtros.</td></tr>}
                        {f.rows.map((s) => (
                            <tr key={s.key}>
                                <td>{s.name || s.key.split("|")[1]}</td><td className="num" data-label="Comprado">{pesos(s.amount)}</td><td className="num" data-label="Facturas">{s.operations}</td>
                                <td data-label="Situación">{CAP_STATUS[s.status]}</td><td className="num" data-label="No se deduce">{pesos(s.excess)}</td>
                                <td data-label="Qué vende"><select style={{ maxWidth: "100%" }} aria-label={`Qué vende ${s.name || s.key}`} disabled={disabled} value={choices[s.key] ?? ""} onChange={(e) => set(s.key, e.target.value)}><option value="">Automático</option>{Object.entries(CAP_CHOICE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </section>
    );
}

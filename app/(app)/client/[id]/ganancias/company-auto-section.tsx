import { useColumnFilters } from "@/app/(app)/_components/column-filters";
import { formatMoney } from "@/lib/format";
import type { CompanyAuto } from "@/lib/income-tax/company-auto";

const pesos = (v: string) => `$ ${formatMoney(v)}`;

/** Ajustes y movimientos que la app calcula sola en sociedades, con la corrección del estudio. */
export function CompanyAutoSection({ auto, inflation, values, disabled, onChange }: { auto: CompanyAuto; /** Corresponde el ajuste por inflación: si no, los movimientos no cuentan. */ inflation: boolean; values: Record<string, string>; disabled: boolean; onChange: (next: Record<string, string>) => void }) {
    const items = auto.items.filter((i) => inflation || !i.movement);
    const f = useColumnFilters(items, [
        { key: "name", label: "Concepto", text: (i) => `${i.name} ${i.note ?? ""}` },
        { key: "adds", label: "En la ganancia", kind: "options", text: (i) => (i.adds ? "Suma" : "Resta") },
        { key: "auto", label: "Según la app", kind: "amount", text: (i) => pesos(i.auto) },
        { key: "used", label: "Importe corregido", kind: "options", text: (i) => (i.corrected ? "Corregido" : "Automático") },
    ]);
    const set = (key: string, v: string) => { const next = { ...values }; if (v === "") delete next[key]; else next[key] = v; onChange(next); };
    return (
        <section className="card stack">
            <h2>Ajustes que la app calcula sola</h2>
            <p>Salen de los libros, los bienes de uso y las compras, y ya están en el cálculo. Para no usar uno, poné 0.{inflation && " Las compras de bienes y los movimientos con los socios entran en el ajuste por inflación dinámico: se computa la inflación desde ese mes, no el importe entero."}</p>
            {items.length === 0 ? <p>No hay ajustes para calcular en este ejercicio.</p> : (
                <>
                    {f.bar()}
                    <div style={{ overflowX: "auto", maxHeight: "32rem" }}>
                        <table className="table table-cards">
                            <thead><tr><th>{f.head("name")}</th><th>{f.head("adds")}</th><th className="num">{f.head("auto", "right")}</th><th>{f.head("used")}</th></tr></thead>
                            <tbody>
                                {f.rows.length === 0 && <tr><td colSpan={4}>Ninguna fila cumple los filtros.</td></tr>}
                                {f.rows.map((i) => (
                                    <tr key={i.key}>
                                        <td>{i.name}{i.note && <><br /><small>{i.note}.</small></>}{i.corrected && i.auto !== i.used && <><br /><small role="status">Se usa {pesos(i.used)}. La app calcula {pesos(i.auto)}: borrá el tuyo para volver al automático.</small></>}</td>
                                        <td data-label="En la ganancia">{i.adds ? "Suma" : "Resta"}</td>
                                        <td className="num" data-label="Según la app">{pesos(i.auto)}</td>
                                        <td data-label="Importe corregido"><input inputMode="decimal" placeholder={i.used === i.auto ? "Automático" : "Sin computar"} style={{ maxWidth: "100%" }} aria-label={`Importe corregido de ${i.name}`} disabled={disabled} value={values[i.key] ?? ""} onChange={(e) => set(i.key, e.target.value)} /></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
            <p><small>Los importes salen de lo último guardado. Si corregís uno, queda el tuyo aunque después cambien los libros.</small></p>
        </section>
    );
}

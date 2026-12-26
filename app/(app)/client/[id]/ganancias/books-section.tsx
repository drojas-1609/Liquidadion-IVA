import { useColumnFilters } from "@/app/(app)/_components/column-filters";
import { formatMoney } from "@/lib/format";
import type { BooksView } from "@/lib/income-tax/books";
import { CATEGORY_LABEL, type BookChoice, type Category, type YearData } from "@/lib/income-tax/types";

const pesos = (v: string) => (v.startsWith("-") ? `-$ ${formatMoney(v.slice(1))}` : `$ ${formatMoney(v)}`);

/** Lo que la declaración toma sola de la contabilidad y de los bienes de uso, con la corrección del estudio. */
export function BooksSection({ view, choices, disabled, onChange, category }: {
    view: BooksView; choices: YearData["books"]; disabled: boolean; onChange: (next: YearData["books"]) => void;
    category: (props: { value: Category | 0 | null; onChange: (v: Category | 0 | null) => void; label: string; empty: string }) => React.ReactNode;
}) {
    const f = useColumnFilters(view.items, [
        { key: "name", label: "Concepto", text: (i) => i.name },
        { key: "auto", label: "Según la app", kind: "amount", text: (i) => pesos(i.auto) },
        { key: "category", label: "Categoría", kind: "options", text: (i) => (i.category === null ? "Sin elegir" : i.category === 0 ? "No computable" : CATEGORY_LABEL[i.category]) },
        { key: "used", label: "Importe corregido", kind: "options", text: (i) => (i.corrected ? "Corregido" : "Automático") },
    ]);
    const set = (key: string, patch: BookChoice) => {
        const next = Object.fromEntries(Object.entries({ ...choices[key], ...patch }).filter(([, v]) => v !== undefined)) as BookChoice, rest = { ...choices };
        if (Object.keys(next).length > 0) rest[key] = next; else delete rest[key];
        onChange(rest);
    };
    return (
        <section className="card stack">
            <h2>Gastos que salen de la contabilidad</h2>
            <p>Sueldos, cargas sociales, Ingresos Brutos, gastos del banco y demás asientos que no son facturas, y la amortización de los bienes de uso. Se suman solos en la categoría general de los gastos, salvo que elijas otra. Si un gasto también está como factura, marcalo «No computable» para no repetirlo.</p>
            {view.items.length > 0 && f.bar()}
            {view.items.length === 0 ? <p>No hay asientos ni bienes de uso de este año para sumar.</p> : (
                <div style={{ overflowX: "auto" }}>
                    <table className="table table-cards">
                        <thead><tr><th>{f.head("name")}</th><th className="num">{f.head("auto", "right")}</th><th>{f.head("category")}</th><th>{f.head("used")}</th></tr></thead>
                        <tbody>{f.rows.length === 0 && <tr><td colSpan={4}>Ninguna fila cumple los filtros.</td></tr>}{f.rows.map((i) => {
                            const choice = choices[i.key] ?? {}, differs = i.corrected && i.source !== "MISSING" && i.auto !== i.used;
                            return (
                                <tr key={i.key}>
                                    <td>{i.name}{i.note && <><br /><small>{i.note}.</small></>}{differs && <><br /><small role="status">Se usa el importe corregido. La app calcula {pesos(i.auto)}: borralo para volver al automático.</small></>}{i.source === "MISSING" && i.corrected && Number(i.auto) !== 0 && <><br /><small role="status">La contabilidad ya tiene {pesos(i.auto)} de sueldos: se usa tu total. Borralo para tomar los asientos.</small></>}
                                        {i.car && <><br /><select style={{ maxWidth: "100%" }} aria-label={`Tope de los automóviles: ${i.name}`} disabled={disabled} value={choice.car ?? ""} onChange={(e) => set(i.key, { car: (e.target.value || undefined) as BookChoice["car"] })}><option value="">¿Lleva tope?</option><option value="CAPPED">Sí, es un automóvil</option><option value="FULL">No: es utilitario, taxi, remis o alquiler</option></select></>}
                                    </td>
                                    <td className="num" data-label="Según la app">{pesos(i.auto)}</td>
                                    <td data-label="Categoría">{category({ value: choice.category ?? null, label: `Categoría de ${i.name}`, empty: i.category === 0 ? "No se deduce" : i.category ? "Automática" : "Elegir", onChange: (v) => set(i.key, { category: v ?? undefined }) })}</td>
                                    <td data-label="Importe corregido"><input inputMode="decimal" placeholder="Automático" style={{ maxWidth: "100%" }} aria-label={`Importe corregido de ${i.name}`} disabled={disabled} value={choice.amount ?? ""} onChange={(e) => set(i.key, { amount: e.target.value === "" ? undefined : e.target.value })} /></td>
                                </tr>
                            );
                        })}</tbody>
                    </table>
                </div>
            )}
            <p><small>Los importes salen de lo último guardado. Si corregís uno, queda el tuyo aunque después cambie la contabilidad.</small></p>
        </section>
    );
}

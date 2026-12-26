import type { CompanyAuto } from "@/lib/income-tax/company-auto";
import { AutoTable } from "./auto-table";

/** Ajustes y movimientos que la app calcula sola en sociedades, con la corrección del estudio. */
export function CompanyAutoSection({ auto, inflation, values, disabled, onChange }: { auto: CompanyAuto; /** Corresponde el ajuste por inflación: si no, los movimientos no cuentan. */ inflation: boolean; values: Record<string, string>; disabled: boolean; onChange: (next: Record<string, string>) => void }) {
    const items = auto.items.filter((i) => inflation || !i.movement);
    return (
        <section className="card stack">
            <h2>Ajustes que la app calcula sola</h2>
            <p>Salen de los libros, los bienes de uso y las compras, y ya están en el cálculo. Para no usar uno, poné 0.{inflation && " Las compras de bienes y los movimientos con los socios entran en el ajuste por inflación dinámico: se computa la inflación desde ese mes, no el importe entero."}</p>
            {items.length === 0 ? <p>No hay ajustes para calcular en este ejercicio.</p> : (
                <AutoTable items={items} values={values} disabled={disabled} onChange={onChange} />
            )}
            <p><small>Los importes salen de lo último guardado. Si corregís uno, queda el tuyo aunque después cambien los libros.</small></p>
        </section>
    );
}

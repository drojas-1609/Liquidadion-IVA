import { formatMoney, parseAmountInput } from "@/lib/format";

/** auto: lo que la app toma sola si el campo queda vacío, con su origen. fixed: importes que se calculan en otra parte de la pantalla. */
export function AmountFields({ labels, values, auto = {}, fixed = {}, disabled, onChange }: { labels: Record<string, string>; values: Record<string, string>; auto?: Record<string, { amount: string; source: string }>; fixed?: Record<string, string>; disabled: boolean; onChange: (key: string, v: string) => void }) {
    return (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 17rem), 1fr))", gap: "0.75rem", alignItems: "end" }}>
            {Object.entries(labels).map(([k, label]) => {
                const a = !(k in fixed) && Number(auto[k]?.amount ?? 0) > 0 ? auto[k] : null, value = fixed[k] ?? values[k] ?? "";
                return <label key={k} className="field"><span>{label}</span>
                    <input inputMode="decimal" placeholder={a ? formatMoney(a.amount) : "0,00"} disabled={disabled || k in fixed} value={value} onChange={(e) => onChange(k, e.target.value)} />
                    {a && (value.trim() ? parseAmountInput(value)?.toFixed(2) !== a.amount && <small role="status">Según {a.source}: $ {formatMoney(a.amount)}. Se usa el tuyo.</small> : <small>Automático, según {a.source}. Para no usarlo, poné 0.</small>)}
                </label>;
            })}
        </div>
    );
}

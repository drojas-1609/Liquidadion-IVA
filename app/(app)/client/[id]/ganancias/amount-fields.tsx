import { formatMoney, parseAmountInput } from "@/lib/format";

/** auto: lo que la app toma sola si el campo queda vacío. */
export function AmountFields({ labels, values, auto = {}, disabled, onChange }: { labels: Record<string, string>; values: Record<string, string>; auto?: Record<string, string>; disabled: boolean; onChange: (key: string, v: string) => void }) {
    return (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 17rem), 1fr))", gap: "0.75rem", alignItems: "end" }}>
            {Object.entries(labels).map(([k, label]) => <label key={k} className="field"><span>{label}</span>
                <input inputMode="decimal" placeholder={Number(auto[k] ?? 0) > 0 ? formatMoney(auto[k]) : "0,00"} disabled={disabled} value={values[k] ?? ""} onChange={(e) => onChange(k, e.target.value)} />
                {Number(auto[k] ?? 0) > 0 && (values[k] ? parseAmountInput(values[k]).toFixed(2) !== auto[k] && <small role="status">La contabilidad dice $ {formatMoney(auto[k])}. Se usa el tuyo.</small> : <small>Automático, según la contabilidad. Para no usarlo, poné 0.</small>)}
            </label>)}
        </div>
    );
}

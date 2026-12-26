import { useState } from "react";
import { useColumnFilters } from "@/app/(app)/_components/column-filters";
import { formatMoney } from "@/lib/format";
import { MAX_WITHHOLDINGS, readWithholdings, WITHHOLDING_TAX, withholdingKey, withholdingTotal, type Withholding } from "@/lib/income-tax/withholdings";

const pesos = (v: string) => (v.startsWith("-") ? `-$ ${formatMoney(v.slice(1))}` : `$ ${formatMoney(v)}`);
const day = (d: string) => d.split("-").reverse().join("/");
const KIND = { WITHHOLDING: "Retención", PERCEPTION: "Percepción" } as const;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

async function tableOf(file: File): Promise<unknown[][]> {
    if (file.size > 2_097_152) throw new Error("El archivo supera los 2 MB: exportá menos meses por vez.");
    const bytes = await file.arrayBuffer();
    if (/\.txt$/i.test(file.name)) {
        let text: string;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = new TextDecoder("windows-1252").decode(bytes); }
        return text.split(/\r?\n/).map((l) => l.split("\t"));
    }
    const X = await import("xlsx"), book = X.read(bytes, { type: "array", sheetRows: MAX_WITHHOLDINGS + 2 });
    return X.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]], { header: 1, blankrows: true, defval: "" });
}

/** Retenciones y percepciones de Ganancias importadas de ARCA. from y to: el período de la declaración. person: también tiene retenciones de sueldos y jubilaciones. */
export function WithholdingsSection({ rows, from, to, person = false, disabled, onChange }: { rows: Withholding[]; from: string; to: string; person?: boolean; disabled: boolean; onChange: (next: Withholding[]) => void }) {
    const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
    const f = useColumnFilters(rows, [
        { key: "date", label: "Fecha", text: (w) => day(w.date) },
        { key: "agent", label: "Agente", text: (w) => `${w.name} ${w.agent}` },
        { key: "kind", label: "Tipo", kind: "options", text: (w) => KIND[w.kind] },
        { key: "regime", label: "Régimen", kind: "options", text: (w) => `${w.regime} ${w.regimeName}` },
        { key: "amount", label: "Importe", kind: "amount", text: (w) => pesos(w.amount) },
    ]);
    async function load(files: File[]) {
        let next = rows;
        const notes: string[] = [], errors: string[] = [];
        for (const file of files) {
            try {
                const r = readWithholdings(await tableOf(file), from, to, next);
                if (r.error) { errors.push(`${file.name}: ${r.error}`); continue; }
                if (next.length + r.rows.length > MAX_WITHHOLDINGS) { errors.push(`${file.name}: se pasa del máximo de ${MAX_WITHHOLDINGS} movimientos por declaración.`); continue; }
                next = [...next, ...r.rows];
                notes.push([`${file.name}: ${count(r.rows.length, "movimiento agregado", "movimientos agregados")}`,
                    r.repeated > 0 && `${count(r.repeated, "ya estaba", "ya estaban")}`,
                    r.outside > 0 && `${r.outside} fuera del ${day(from)} al ${day(to)}`,
                    r.otherTax > 0 && `${r.otherTax} de otro impuesto`].filter(Boolean).join(", ") + ".");
                if (r.invalid.length > 0) errors.push(`${file.name}: no se pudo leer ${r.invalid.length === 1 ? "la fila" : "las filas"} ${r.invalid.slice(0, 10).join(", ")}${r.invalid.length > 10 ? "…" : ""}. Revisalas en ARCA: no están sumadas.`);
            } catch (e) { errors.push(`${file.name}: ${e instanceof Error && e.message.startsWith("El archivo") ? e.message : "no se pudo leer. Exportalo de nuevo a Excel o a texto."}`); }
        }
        if (next !== rows) onChange([...next].sort((a, b) => a.date.localeCompare(b.date)));
        setMessage({ error: errors.length > 0, text: [...notes, ...errors, ...(next.length > rows.length ? ["Guardá para sumarlos al cálculo."] : [])].join(" ") });
    }
    return (
        <div className="stack">
            {!disabled && <label className="field"><span>Archivos de «Mis Retenciones» (Excel o texto)</span>
                <input type="file" multiple accept=".xls,.xlsx,.txt" onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; if (files.length > 0) void load(files); }} />
                <small>En ARCA, consultá las impositivas del {day(from)} al {day(to)}: {person ? "una vez el impuesto 217 (Ganancias) y otra el 787 (sueldos y jubilaciones)" : "impuesto 217 (Ganancias)"}. El archivo no dice de quién es: fijate que sea de este cliente.</small>
            </label>}
            {message && <p role={message.error ? "alert" : "status"}>{message.text}</p>}
            {rows.length > 0 && (
                <details>
                    <summary>{count(rows.length, "movimiento importado", "movimientos importados")}: {pesos(withholdingTotal(rows, "WITHHOLDING"))} de retenciones y {pesos(withholdingTotal(rows, "PERCEPTION"))} de percepciones</summary>
                    {f.bar()}
                    <div style={{ overflowX: "auto", maxHeight: "28rem" }}>
                        <table className="table table-cards">
                            <thead><tr><th>{f.head("date")}</th><th>{f.head("agent")}</th><th>{f.head("kind")}</th><th>{f.head("regime")}</th><th className="num">{f.head("amount", "right")}</th>{!disabled && <th><span className="sr-only">Acciones</span></th>}</tr></thead>
                            <tbody>
                                {f.rows.length === 0 && <tr><td colSpan={6}>Ninguna fila cumple los filtros.</td></tr>}
                                {f.rows.map((w) => {
                                    const key = withholdingKey(w);
                                    return (
                                        <tr key={key}>
                                            <td data-label="Fecha">{day(w.date)}</td>
                                            <td data-label="Agente">{w.name}<br /><small>{w.agent}{w.certificate && ` · certificado ${w.certificate}`}</small></td>
                                            <td data-label="Tipo">{KIND[w.kind]}<br /><small>{WITHHOLDING_TAX[w.tax]}</small></td>
                                            <td data-label="Régimen">{w.regime} <small>{w.regimeName}</small></td>
                                            <td className="num" data-label="Importe">{pesos(w.amount)}</td>
                                            {!disabled && <td><button type="button" className="btn btn-secondary btn-sm" aria-label={`Quitar ${KIND[w.kind].toLowerCase()} del ${day(w.date)} de ${w.name}`} onClick={() => onChange(rows.filter((x) => withholdingKey(x) !== key))}>Quitar</button></td>}
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    {!disabled && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => { onChange([]); setMessage(null); }}>Quitar todos</button></div>}
                </details>
            )}
        </div>
    );
}

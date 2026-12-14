"use client";
import { createContext, useContext, useState } from "react";
import Link from "next/link";
import { display } from "@/lib/iibb/cm-draft";
import { jurisdictionLabel } from "@/lib/iibb/jurisdictions";

type Row = { code: string; payable: bigint; favor: bigint };
const Context = createContext<{ rows: Row[]; save: (rows: Row[]) => void }>({ rows: [], save: () => {} });
export const usePosition = () => useContext(Context);

// El simulador CM no persiste la DDJJ. Sólo se conserva el último cálculo
// mientras se navega dentro de este segmento de cliente y período.
export function PositionProvider({ children }: { children: React.ReactNode }) {
    const [rows, save] = useState<Row[]>([]);
    return <Context.Provider value={{ rows, save }}>{children}</Context.Provider>;
}

export function Position({ href, cm, local, pending }: {
    href: string; cm: boolean; local: Row | null; pending: boolean;
}) {
    const { rows } = usePosition();
    const items = cm ? rows : local && !pending ? [local] : [];
    const payable = items.reduce((v, r) => v + r.payable, BigInt(0));
    const favor = items.reduce((v, r) => v + r.favor, BigInt(0));
    const color = !items.length ? "var(--secondary)" : payable ? "var(--error)" : "var(--success)";
    return <div className="card glass-panel" style={{ borderColor: color }}>
        <h3 style={{ fontSize: "1.25rem", marginBottom: "var(--spacing-md)" }}>Posición IIBB</h3>
        {items.length ? <>
            <div style={{ fontSize: "2rem", fontWeight: "bold", color }}>${display(payable || favor)}</div>
            <p>{payable ? "A pagar" : favor ? "Saldo a favor" : "Sin saldo"}</p>
            {!!payable && !!favor && <strong style={{ color: "var(--success)" }}>${display(favor)} a favor en otras jurisdicciones</strong>}
            {cm && <>
                <p>Última simulación CM · Recalculá si modificaste datos.</p>
                {items.map(r => <div key={r.code}>{jurisdictionLabel(r.code)} · ${display(r.payable || r.favor)} {r.payable ? "a pagar" : r.favor ? "a favor" : ""}</div>)}
            </>}
        </> : <p>{cm ? "Convenio Multilateral · Calculá la liquidación para ver los saldos por jurisdicción durante esta visita." :
            local ? "Pendiente de cálculo · Revisá actividades y alícuotas." : "Revisá la inscripción y jurisdicción de IIBB."}</p>}
        <Link href={href} className="btn btn-primary" style={{ width: "100%", marginTop: "var(--spacing-lg)" }}>Ver liquidación de IIBB</Link>
    </div>;
}

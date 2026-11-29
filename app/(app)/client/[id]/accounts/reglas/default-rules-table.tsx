"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { currentCode, ruleBody, type AccountRef, type ActivityRow } from "@/lib/account-rules-screen";
import { AccountRowEditor } from "./account-row-editor";
import { postAccountRule } from "./rules-api";

/**
 * Tabla por actividad (proveedores · cuenta de compras). Cada fila muestra la
 * cuenta vigente: la regla del cliente para ese prefijo o, si no hay, la de la
 * tabla predeterminada. «Editar» guarda una regla del cliente con ese prefijo
 * (POST existente: crea o reemplaza sólo esa clave); las demás filas no cambian.
 * Una fila en edición a la vez. No es optimista: al guardar recarga los datos.
 */
export function DefaultRulesTable(props: { clientId: string; canEdit: boolean; accounts: AccountRef[]; rows: ActivityRow[] }) {
    const router = useRouter();
    const [editing, setEditing] = useState<string | null>(null);
    const [saved, setSaved] = useState<string | null>(null);
    const [refreshing, startTransition] = useTransition();
    const canEdit = props.canEdit && props.accounts.length > 0;

    async function save(prefix: string, accountCode: string): Promise<string | null> {
        const err = await postAccountRule(props.clientId, ruleBody({ category: "PURCHASES", field: "IMPUTATION", prefix }, accountCode));
        if (err) return err;
        setSaved(`Prefijo ${prefix}: cuenta guardada.`);
        startTransition(() => {
            setEditing(null);
            router.refresh();
        });
        return null;
    }

    return (
        <>
            <table className="table">
                <thead><tr><th>Prefijo</th><th>Rubro</th><th>Cuentas candidatas (por nombre)</th><th>Cuenta en el plan del cliente</th></tr></thead>
                <tbody>
                    {props.rows.map((r) => (
                        <tr key={r.prefix} data-prefix={r.prefix}>
                            <td>{r.prefix}</td>
                            <td>{r.label}</td>
                            <td className="text-sm">{r.candidates.join(" → ")}</td>
                            <td style={{ minWidth: 280 }}>
                                <AccountRowEditor
                                    rowName={`el prefijo ${r.prefix} (${r.label})`}
                                    current={currentCode(r)}
                                    accounts={props.accounts}
                                    canEdit={canEdit}
                                    editing={editing === r.prefix}
                                    locked={refreshing || (editing !== null && editing !== r.prefix)}
                                    onStart={() => { setSaved(null); setEditing(r.prefix); }}
                                    onCancel={() => { setSaved(null); setEditing(null); }}
                                    onSave={(code) => save(r.prefix, code)}
                                >
                                    {r.clientRule ? (
                                        <>
                                            {r.clientRule.accountLabel}
                                            <br /><span className="text-sm muted">Regla del cliente{r.defaultAccount && r.defaultAccount.code !== r.clientRule.accountCode ? ` · predeterminada: ${r.defaultAccount.label}` : ""}</span>
                                        </>
                                    ) : r.defaultAccount ? (
                                        <>
                                            {r.defaultAccount.label}
                                            <br /><span className="text-sm muted">Predeterminada</span>
                                        </>
                                    ) : (
                                        <span className="muted">No hay en el plan una cuenta «{r.candidates.join("» ni «")}»</span>
                                    )}
                                </AccountRowEditor>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <p role="status" aria-live="polite" className="text-sm" style={{ minHeight: "1.25em" }}>{saved && !refreshing ? saved : ""}</p>
        </>
    );
}

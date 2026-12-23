/** Botón que abre ARCA en otra pestaña con la clave guardada del cliente. El servidor vuelve a controlar el permiso. */
export function ArcaLogin({ clientId, clientName, label }: { clientId: string; clientName: string; label?: string }) {
    return (
        <form method="post" action={`/api/clients/${clientId}/arca-login`} target="_blank" rel="noopener" className="arca-login">
            <button type="submit" className={label ? "btn btn-secondary" : "arca-login-icon"} title={`Entrar a ARCA como ${clientName}`} aria-label={`Entrar a ARCA como ${clientName}`}>
                {label ?? "ARCA"}
            </button>
        </form>
    );
}

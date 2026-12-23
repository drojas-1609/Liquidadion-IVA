"use client";
import { useEffect, useState } from "react";

const AGAIN = "Volvé a abrir el enlace que te mandó el estudio para intentar de nuevo.";
const RESULTS: Record<string, string> = {
    enlace: "El enlace no es válido, ya se usó o venció. Pedile uno nuevo al estudio.",
    cancelado: `No se vinculó ninguna cuenta. ${AGAIN}`,
    permiso: `Falta el permiso para enviar mails: en la pantalla de Google hay que dejarlo tildado. ${AGAIN}`,
    google: `Google no completó la vinculación. ${AGAIN}`,
};
const RETRY = "No se pudo conectar. Volvé a intentar en unos minutos.";

async function ask(method: "GET" | "POST") {
    const response = await fetch("/api/vincular-gmail", { method, headers: { "x-vincular": window.location.hash.slice(1) }, cache: "no-store" }).catch(() => null);
    if (!response?.ok) throw new Error(response?.status === 404 ? RESULTS.enlace : RETRY);
    return response.json();
}

export function LinkForm({ result }: { result?: string }) {
    const [client, setClient] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (result) return;
        ask("GET").then((data) => setClient(data.client), (reason: Error) => setError(reason.message));
    }, [result]);

    if (result === "ok") return <p role="status" className="callout callout-success">Listo: tu Gmail quedó vinculado. Ya podés cerrar esta página.</p>;
    if (result) return <p role="alert" className="callout callout-error">{RESULTS[result] ?? RESULTS.google}</p>;
    if (error) return <p role="alert" className="callout callout-error">{error}</p>;
    if (!client) return <p>Cargando…</p>;
    return (
        <>
            <p>Vas a vincular tu Gmail para que los comprobantes de <strong>{client}</strong> salgan desde tu dirección.</p>
            <ul style={{ paddingLeft: "1.25rem" }}>
                <li>La app sólo puede <strong>enviar</strong> mails en tu nombre. No puede leer los que tenés.</li>
                <li>No vemos tu contraseña: ingresás directamente en Google.</li>
                <li>Los comprobantes los envía el estudio a quien corresponda, y te quedan en «Enviados».</li>
                <li>Podés quitar el permiso cuando quieras en <a href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">tu cuenta de Google</a>.</li>
            </ul>
            <p><a href="https://derocompany.com.ar/politica-de-privacidad/" target="_blank" rel="noreferrer">Política de privacidad</a></p>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => { setBusy(true); ask("POST").then((data) => window.location.assign(data.url), (reason: Error) => setError(reason.message)); }}>{busy ? "Abriendo Google…" : "Continuar con Google"}</button>
        </>
    );
}

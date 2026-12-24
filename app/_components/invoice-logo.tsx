"use client";

import { useState } from "react";
import { shrink } from "./receipt-image";

const read = (blob: Blob) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^.*?,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
});

/** Logo de los comprobantes: lo cargan el estudio o el propio cliente. */
export function InvoiceLogo({ url, initial, canEdit }: { url: string; initial: string | null; canEdit: boolean }) {
    const [logo, setLogo] = useState(initial);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ tone: "status" | "alert"; text: string } | null>(null);

    async function save(next: () => Promise<string | null>) {
        setBusy(true); setMessage(null);
        try {
            const value = await next();
            const response = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ logo: value }) });
            if (response.ok) { setLogo(value); setMessage({ tone: "status", text: value ? "Logo guardado: sale en las facturas y notas." : "Logo quitado." }); }
            else setMessage({ tone: "alert", text: (await response.json().catch(() => null))?.error?.message ?? "No se pudo guardar. Probá de nuevo." });
        } catch (e) { setMessage({ tone: "alert", text: e instanceof TypeError ? "Sin conexión. Probá de nuevo." : "No se pudo leer la imagen. Elegí un logo en PNG o JPG." }); }
        setBusy(false);
    }

    return (
        <section className="card stack" style={{ marginBottom: "var(--spacing-lg)" }}>
            <h2 style={{ fontSize: "1.25rem" }}>Logo de los comprobantes</h2>
            <p className="muted">Sale arriba a la izquierda en facturas y notas. Es opcional.</p>
            {/* eslint-disable-next-line @next/next/no-img-element -- imagen incrustada, sin archivo que optimizar */}
            {logo && <img src={`data:image/jpeg;base64,${logo}`} alt="Logo cargado" style={{ maxWidth: 220, maxHeight: 90, objectFit: "contain", alignSelf: "flex-start", borderRadius: 6 }} />}
            {canEdit && <div style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "end" }}>
                <label className="field"><span>{logo ? "Cambiar el logo (PNG o JPG)" : "Elegir el logo (PNG o JPG)"}</span>
                    <input className="input" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void save(async () => read(await shrink(file, 600))); }} /></label>
                {logo && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void save(async () => null)}>Quitar logo</button>}
            </div>}
            {message && <p role={message.tone} className={message.tone === "alert" ? "text-error" : undefined}>{message.text}</p>}
        </section>
    );
}

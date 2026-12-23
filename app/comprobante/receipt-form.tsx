"use client";
import { useEffect, useState } from "react";

const MAX = 3_000_000;
const RETRY = "No se pudo conectar. Volvé a intentar en unos minutos.";

/** Las fotos del teléfono pesan más que el tope: se achican acá y salen como JPG. */
async function shrink(file: File): Promise<Blob> {
    if (file.type === "application/pdf") return file;
    const image = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 2000 / Math.max(image.width, image.height)), canvas = document.createElement("canvas");
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error()), "image/jpeg", 0.85));
}

export function ReceiptForm() {
    const [due, setDue] = useState<{ tax: string; period: string; open: boolean } | null>(null);
    const [file, setFile] = useState<File | null>(null);
    const [error, setError] = useState("");
    const [invalid, setInvalid] = useState("");
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState(false);
    const headers = () => ({ "x-comprobante": window.location.hash.slice(1) });

    useEffect(() => {
        fetch("/api/comprobante", { headers: headers(), cache: "no-store" })
            .then(async (response) => response.ok ? setDue(await response.json()) : setInvalid(response.status === 404 ? "El enlace no es válido o ya venció. Respondé el mensaje del estudio con el comprobante adjunto." : RETRY))
            .catch(() => setInvalid(RETRY));
    }, []);

    async function send() {
        if (!file) return;
        setBusy(true);
        setError("");
        try {
            const body = await shrink(file).catch(() => { throw new Error("No se pudo leer el archivo. Elegí un PDF o una foto."); });
            if (body.size > MAX) throw new Error("El archivo supera los 3 MB. Enviá una captura o respondé el mensaje con el archivo adjunto.");
            const response = await fetch("/api/comprobante", { method: "POST", headers: { ...headers(), "Content-Type": "application/octet-stream" }, body }).catch(() => { throw new Error(RETRY); });
            if (!response.ok) throw new Error((await response.json().catch(() => null))?.error?.message ?? RETRY);
            setDone(true);
        } catch (e) {
            setError((e as Error).message);
        }
        setBusy(false);
    }

    if (invalid) return <p role="alert" className="callout callout-error">{invalid}</p>;
    if (!due) return <p role="status">Abriendo el enlace…</p>;
    if (done) return <p role="status" className="callout callout-success">Recibimos tu comprobante. ¡Gracias! Ya podés cerrar esta página.</p>;
    if (!due.open) return <p role="status" className="callout callout-success">El pago de {due.tax} de {due.period} ya está registrado. No hace falta que envíes nada.</p>;
    return (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <p>Pago de <strong>{due.tax}</strong> del período <strong>{due.period}</strong>.</p>
            <label className="stack">Elegí el comprobante: PDF, foto o captura de pantalla
                <input className="input" type="file" accept="application/pdf,image/jpeg,image/png" required disabled={busy} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setError(""); }} /></label>
            {error && <p role="alert" className="callout callout-error">{error}</p>}
            <button className="btn btn-primary" disabled={busy || !file} aria-busy={busy}>{busy ? "Subiendo…" : "Subir comprobante"}</button>
        </form>
    );
}

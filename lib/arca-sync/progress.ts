const labels = {
    LOGIN: "Iniciando sesión", SERVICE: "Abriendo el servicio", REPRESENTATION: "Verificando al contribuyente",
    QUERY: "Consultando el período", LEDGER: "Abriendo el período en Portal IVA", BOOK: "Buscando el libro",
    IMPORT: "Esperando la importación de ARCA", EXPORT: "Descargando el archivo", PREPARE: "Preparando la vista previa",
    UPLOAD: "Cargando los libros de ventas y compras", ADJUST: "Cargando las contribuciones a la Seguridad Social",
    OPENING: "Cargando la apertura de otros conceptos", PREVIEW: "Leyendo la vista previa de ARCA",
    SUBMIT: "Presentando el Libro IVA", DECLARATION: "Cargando y comparando la declaración jurada", DECLARE: "Presentando la declaración jurada",
    RECEIPTS: "Presentada. Descargando los acuses",
};
export type Stage = keyof typeof labels;
export function progressOf(value: unknown) {
    if (!value || typeof value !== "object") return null;
    const { stage, retry } = value as Record<string, unknown>;
    if (typeof stage !== "string" || !Object.hasOwn(labels, stage) || typeof retry !== "number"
        || !Number.isInteger(retry) || retry < 0 || retry > 3) return null;
    return { stage: stage as Stage, retry };
}

export function progressLabel(issues: unknown) {
    const item = Array.isArray(issues) && progressOf(issues[0]);
    return item ? labels[item.stage] + (item.retry ? " · Reintento de espera " + item.retry + " de 3" : "") : "";
}

// Sólo para observar la pantalla, nunca para enviar formularios.
export async function waitReadOnly(wait: (ms: number) => Promise<unknown>, budget: number,
    deadline: number, beforeRetry: (retry: number) => Promise<void>) {
    for (let i = 0; i < 4; i++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw Object.assign(new Error("ARCA_WAIT_LIMIT"), { name: "TimeoutError" });
        try {
            await wait(Math.min(remaining, budget * [0.1, 0.2, 0.3, 0.4][i]));
            return;
        } catch (error) {
            if (!(error instanceof Error) || error.name !== "TimeoutError" || i === 3 || Date.now() >= deadline) throw error;
            await beforeRetry(i + 1);
        }
    }
}

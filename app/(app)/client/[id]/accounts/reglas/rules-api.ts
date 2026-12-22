import { saveErrorMessage } from "@/lib/account-rules-screen";

/**
 * Guarda (crea o reemplaza) una regla del cliente con el POST existente.
 * Devuelve null si se guardó o el mensaje de error para mostrar en pantalla.
 */
export async function postAccountRule(clientId: string, body: { category: string; field: string; activityPrefix: string; accountCode: string }): Promise<string | null> {
    try {
        const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/account-rules`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        if (res.ok) return null;
        return saveErrorMessage(res.status, await res.json().catch(() => null));
    } catch {
        return "No se pudo conectar con el servidor. Probá de nuevo.";
    }
}

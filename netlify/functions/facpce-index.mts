import { syncOrigin } from "../../lib/arca-sync/auth";

// Todos los días a las 9 (hora argentina) busca el índice FACPCE nuevo. FACPCE lo
// publica a mediados de mes (la planilla anuncia la fecha); leer a diario es
// barato y no agrega nada si no hay mes nuevo, así el índice entra el mismo día.
export const config = { schedule: "0 12 * * *" };

export default async function facpceIndex() {
    const origin = syncOrigin();
    const token = process.env.FACPCE_INDEX_CRON_TOKEN;
    if (!origin || !token) return new Response(null, { status: 204 });
    const response = await fetch(new URL("/api/internal/facpce-index", origin), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(55000),
        redirect: "error",
    });
    if (!response.ok) throw new Error("FACPCE_INDEX_TICK_FAILED");
    return new Response(null, { status: 204 });
}

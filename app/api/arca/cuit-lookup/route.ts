import {
    requireAuthenticatedProfile,
    resolveActiveOrganization,
    requireOrganizationRole,
    parseJsonBody,
    withApiAuthz,
} from "@/lib/auth/authz";
import { ROLES_CREATE } from "@/lib/auth/roles";
import { cuitLookupResponse } from "@/lib/arca-padron/lookup-response";

// POST /api/arca/cuit-lookup — consulta del CUIT en el padrón de ARCA para
// PROPONER datos en el alta o edición de un cliente (OWNER / ADMIN / ACCOUNTANT / OPERATOR).
//
// Orden: auth -> organización -> rol -> parseo -> CUIT (422) -> límite de uso
// (429) -> consulta. El CUIT viaja en el cuerpo (no en la URL). La consulta NO
// crea ni modifica clientes, no persiste la respuesta y no registra el CUIT ni
// credenciales. Sin configuración: 200 { status: "NOT_CONFIGURED" } (la UI
// mantiene el alta manual).
//
// Producción (compuerta abierta): interruptor y habilitación de la organización
// en la base -> cupos propios compartidos en PostgreSQL -> consulta ->
// auditoría mínima (ver lib/arca-padron/production-lookup.ts). Homologación y
// ensayo local conservan el límite por instancia.
export const POST = withApiAuthz(async (request: Request) => {
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_CREATE, { module: "ARCA_PADRON" });

    return cuitLookupResponse({ profileId, organizationId }, await parseJsonBody(request));
});

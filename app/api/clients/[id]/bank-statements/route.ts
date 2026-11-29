import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { confirmStatement, MAX_STATEMENT_BYTES, previewStatement, readStatement } from "@/lib/bank-statements/service";
import { backupAfterImport } from "@/lib/drive/backup-service";

type Ctx = { params: Promise<{ id: string }> };
export const maxDuration = 26;

// POST /api/clients/[id]/bank-statements { file (PDF en base64), mode: "preview" | "confirm", newAccount? }
// Extracto de banco o billetera (Pagos y conciliación). «preview» no escribe;
// «confirm» vuelve a leer el archivo, crea la cuenta si es el primer extracto,
// omite movimientos ya cargados e imputa los nuevos. Volver a confirmar el
// mismo archivo devuelve el resultado anterior (sha256). El PDF confirmado se
// respalda en Drive (categoría BANCOS: <cliente>/BANCOS/<cuenta>/<año>); si el
// respaldo falla no hace fallar la carga (queda para reintentar).
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();

    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > 6 * 1024 * 1024) throw new ValidationError("El archivo supera el tamaño admitido (4 MB).", "file");
    const body = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ValidationError("cuerpo inválido", "file");
    const extra = Object.keys(body).find((k) => !["file", "mode", "newAccount"].includes(k));
    if (extra) throw new ValidationError("campo no admitido", extra);
    if (typeof body.file !== "string" || body.file.length > Math.ceil((MAX_STATEMENT_BYTES * 4) / 3) + 4) throw new ValidationError("Adjuntá el PDF del extracto (hasta 4 MB).", "file");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body.file)) throw new ValidationError("El archivo no llegó completo. Volvé a elegirlo.", "file");
    const mode = body.mode;
    if (mode !== "preview" && mode !== "confirm") throw new ValidationError("modo inválido", "mode");
    let newAccount: { label: string; chartAccountCode: string } | undefined;
    if (body.newAccount !== undefined) {
        const na = body.newAccount as Record<string, unknown> | null;
        if (!na || typeof na.label !== "string" || typeof na.chartAccountCode !== "string") throw new ValidationError("datos de la cuenta inválidos", "newAccount");
        newAccount = { label: na.label, chartAccountCode: na.chartAccountCode.trim() };
    }
    const bytes = Uint8Array.from(Buffer.from(body.file, "base64"));
    const scope = { organizationId, clientId: id, profileId };

    if (mode === "preview") {
        const p = await previewStatement(prisma, scope, bytes);
        return NextResponse.json({
            format: p.parsed.format,
            institution: p.parsed.institution,
            kind: p.parsed.kind,
            accountRefLast4: p.parsed.accountRef ? p.parsed.accountRef.slice(-4) : null,
            holderMatches: p.holderMatches,
            dateFrom: p.parsed.dateFrom,
            dateTo: p.parsed.dateTo,
            opening: p.parsed.opening.toFixed(2),
            closing: p.parsed.closing.toFixed(2),
            inflows: p.parsed.inflows.toFixed(2),
            outflows: p.parsed.outflows.toFixed(2),
            movementCount: p.parsed.movements.length,
            newMovements: p.newMovements,
            statusCounts: p.statusCounts,
            errors: p.parsed.errors.slice(0, 20).map((e) => e.message),
            warnings: p.parsed.warnings,
            account: p.account ? { id: p.account.id, label: p.account.label, chartAccountCode: p.account.chartAccountCode } : null,
            alreadyLoaded: p.alreadyLoaded,
        });
    }
    const read = await readStatement(bytes);
    const result = await prisma.$transaction((tx) => confirmStatement(tx, scope, read, { newAccount }), { timeout: 25_000, maxWait: 5_000 });
    if (!result.replayed && read.parsed.dateTo) {
        const fa = await prisma.financialAccount.findFirst({ where: { id: result.financialAccountId, organizationId, clientId: id }, select: { label: true } });
        const [year, month] = read.parsed.dateTo.split("-");
        // Extracto mensual (hasta 40 días, p. ej. 30/09 al 30/10): el mes del cierre. Trimestral: el rango.
        const days = (Date.parse(read.parsed.dateTo) - Date.parse(read.parsed.dateFrom ?? read.parsed.dateTo)) / 86_400_000;
        const from = (read.parsed.dateFrom ?? read.parsed.dateTo).slice(0, 7);
        const period = days <= 40 ? `${year}-${month}` : `${from} A ${year}-${month}`;
        await backupAfterImport(prisma, {
            organizationId, clientId: id, periodId: null, year: Number(year), bank: fa?.label ?? read.parsed.institution,
            category: "BANCOS", source: "bank-statement", description: `EXTRACTO ${period}`, originalName: "extracto.pdf", bytes, profileId,
        });
    }
    return NextResponse.json(result);
});

import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { Prisma } from "@prisma/client";
import { applyChartImport, previewChartImport } from "@/lib/accounting/chart-import-service";
import { ACCOUNT_ROLE_LABEL } from "@/lib/accounting/chart-models";

type Ctx = { params: Promise<{ id: string }> };
const MAX_ROWS = 3_000;
const MAX_FILE = 2 * 1024 * 1024;

function readSheet(b: Record<string, unknown>): unknown[][] {
    if (typeof b.file !== "string" || b.file.length > Math.ceil((MAX_FILE * 4) / 3) + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.file)) throw new ValidationError("Adjuntá el plan de cuentas (Excel o CSV, hasta 2 MB).", "file");
    const name = typeof b.name === "string" ? b.name.toLowerCase() : "";
    let rows: unknown[][];
    try {
        const buf = Buffer.from(b.file, "base64");
        // sheetRows: lee como máximo esas filas (un rango declarado enorme no consume memoria de más).
        const opts = { sheetRows: MAX_ROWS + 51, cellFormula: false, cellHTML: false, cellStyles: false } as const;
        // raw en CSV y códigos como texto en Excel: «1.1.01» o «0101» no se convierten en números.
        const wb = name.endsWith(".csv") ? XLSX.read(buf.toString("utf8"), { ...opts, type: "string", raw: true }) : XLSX.read(buf, { ...opts, type: "buffer" });
        const ws = wb.Sheets[wb.SheetNames[0]];
        rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: "" });
    } catch {
        throw new ValidationError("No se pudo leer la planilla: usá Excel (.xlsx) o CSV.", "file");
    }
    // Más filas que el límite: se rechaza (no se corta en silencio un plan que después reemplaza al actual).
    if (rows.length > MAX_ROWS + 50) throw new ValidationError(`La planilla tiene más de ${MAX_ROWS} cuentas.`, "file");
    return rows;
}

// POST /api/clients/[id]/accounts/import { file (base64), name, apply?: "REPLACE" | "ADD", acknowledgeIssues? }
// Sin «apply»: vista previa (no graba). Con «apply»: aplica si el modo coincide con el de la vista previa.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new ValidationError("datos inválidos", "file");
    const rows = readSheet(b);
    const scope = { organizationId, clientId: id };
    if (b.apply === undefined) {
        const p = await previewChartImport(prisma, scope, rows);
        return NextResponse.json({
            mode: p.mode, reason: p.reason, renumbered: p.renumbered, total: p.total, remove: p.remove,
            create: p.create.slice(0, MAX_ROWS).map((a) => ({ ...a, role: a.role ? ACCOUNT_ROLE_LABEL[a.role] : null })), createCount: p.create.length,
            update: p.update.map((u) => ({ code: u.code, name: u.name, newName: u.newName, legacyCode: u.legacyCode })),
            issues: p.issues.slice(0, 100),
        });
    }
    if (b.apply !== "REPLACE" && b.apply !== "ADD") throw new ValidationError("modo inválido", "apply");
    const mode = b.apply;
    const r = await prisma.$transaction(async (tx) => {
        const res = await applyChartImport(tx, { ...scope, profileId }, rows, mode, b.acknowledgeIssues === true);
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "chart.import", targetType: "Client", targetId: id, metadata: res });
        return res;
    }, { timeout: 30_000, maxWait: 5_000 }).catch((e: unknown) => {
        // Dos importaciones simultáneas del mismo cliente: choca el índice único (cliente, código).
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ConflictError("Otra importación del plan se aplicó al mismo tiempo: volvé a leer la planilla.");
        throw e;
    });
    return NextResponse.json(r);
});

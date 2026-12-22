import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import * as XLSX from "xlsx";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ValidationError } from "@/lib/auth/errors";
import { clearInvestments, computeAndSaveInvestments, importInvestments, loadInvestments, postInvestments, unpostInvestments } from "@/lib/eecc/investments-service";
import { investmentsWorkbook } from "@/lib/eecc/investments-export";
import { INVESTMENTS_MAX_ITEMS } from "@/lib/eecc/investments";

type Ctx = { params: Promise<{ id: string; fyId: string }> };
const MAX_FILE = 2 * 1024 * 1024;

// GET /api/clients/[id]/fiscal-years/[fyId]/investments — tenencia, cálculo y papel guardado; ?format=xlsx descarga el papel de trabajo.
export const GET = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    const view = await prisma.$transaction((tx) => loadInvestments(tx, { organizationId, clientId: id }, fyId), { timeout: 30_000, maxWait: 5_000 });
    if (new URL(request.url).searchParams.get("format") !== "xlsx") return NextResponse.json(view);
    const paper = view.saved && !view.saved.stale ? view.saved.paper : view.current;
    const client = await prisma.client.findFirst({ where: { id, organizationId }, select: { name: true } });
    const buf = investmentsWorkbook(paper, view.items, { client: client?.name ?? "", fiscalYear: view.fiscalYear.name, startDate: view.fiscalYear.startDate, endDate: view.fiscalYear.endDate, source: view.source?.name ?? null }, view.accountLabels);
    return new NextResponse(new Uint8Array(buf), {
        headers: {
            "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="inversiones-${view.fiscalYear.endDate}.xlsx"`,
            "Cache-Control": "no-store",
        },
    });
});

function readSheet(b: Record<string, unknown>) {
    if (typeof b.file !== "string" || b.file.length > Math.ceil((MAX_FILE * 4) / 3) + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.file)) throw new ValidationError("Adjuntá la planilla de inversiones (Excel o CSV, hasta 2 MB).", "file");
    const name = typeof b.name === "string" ? b.name.slice(0, 200) : "";
    const buf = Buffer.from(b.file, "base64");
    let rows: unknown[][];
    try {
        // sheetRows: lee como máximo esas filas (un rango declarado enorme no consume memoria de más).
        const opts = { sheetRows: INVESTMENTS_MAX_ITEMS + 51, cellFormula: false, cellHTML: false, cellStyles: false } as const;
        const wb = name.toLowerCase().endsWith(".csv") ? XLSX.read(buf.toString("utf8"), { ...opts, type: "string", raw: true }) : XLSX.read(buf, { ...opts, type: "buffer" });
        rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: "" });
    } catch {
        throw new ValidationError("No se pudo leer la planilla: usá Excel (.xlsx) o CSV.", "file");
    }
    if (rows.length > INVESTMENTS_MAX_ITEMS + 50) throw new ValidationError(`La planilla tiene más de ${INVESTMENTS_MAX_ITEMS} filas.`, "file");
    return { rows, name, sha256: createHash("sha256").update(buf).digest("hex") };
}

// POST { action: "import", file (base64), name, defaultAccountId? } | { action: "compute", resultAccountId? } | { action: "post" } | { action: "clear" }
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new ValidationError("datos inválidos", "action");
    const s = { organizationId, clientId: id, profileId };
    switch (b.action) {
        case "import": {
            const sheet = readSheet(b);
            const def = b.defaultAccountId;
            if (def !== undefined && def !== null && (typeof def !== "string" || def.length > 40)) throw new ValidationError("cuenta inválida", "defaultAccountId");
            const defaultAccountId = typeof def === "string" ? def : null;
            return NextResponse.json(await prisma.$transaction((tx) => importInvestments(tx, s, fyId, { ...sheet, defaultAccountId }), { timeout: 30_000, maxWait: 5_000 }));
        }
        case "compute": return NextResponse.json(await prisma.$transaction((tx) => computeAndSaveInvestments(tx, s, fyId, b), { timeout: 30_000, maxWait: 5_000 }));
        case "post": return NextResponse.json(await prisma.$transaction((tx) => postInvestments(tx, s, fyId), { timeout: 30_000, maxWait: 5_000 }));
        case "clear": return NextResponse.json(await prisma.$transaction((tx) => clearInvestments(tx, s, fyId), { timeout: 30_000, maxWait: 5_000 }));
        default: throw new ValidationError("acción inválida", "action");
    }
});

// DELETE — quita el asiento de valuación registrado (el papel queda como propuesto).
export const DELETE = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    return NextResponse.json(await prisma.$transaction((tx) => unpostInvestments(tx, { organizationId, clientId: id, profileId }, fyId), { timeout: 30_000, maxWait: 5_000 }));
});

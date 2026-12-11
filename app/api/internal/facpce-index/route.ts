import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { withApiAuthz } from "@/lib/auth/authz";
import { runIndexImport } from "@/lib/eecc/facpce-index-service";
import { facpceCronAuthorized } from "@/lib/eecc/facpce-cron-auth";

export const maxDuration = 60;

// POST /api/internal/facpce-index — llamada por la tarea programada diaria
// (netlify/functions/facpce-index.mts): lee la planilla oficial de FACPCE y
// agrega los meses nuevos. Sin sesión de usuario: la autoriza
// FACPCE_INDEX_CRON_TOKEN (32 caracteres o más).
export const POST = withApiAuthz(async (request: Request) => {
    if (!facpceCronAuthorized(request.headers.get("authorization"))) {
        return NextResponse.json({ error: { code: "UNAUTHORIZED" } }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    const r = await runIndexImport(prisma, { trigger: "SCHEDULED" });
    return NextResponse.json({ status: r.status, added: r.added, lastMonth: r.lastMonth, discrepancies: r.discrepancies.length, errorCode: r.errorCode }, { headers: { "Cache-Control": "no-store" } });
});

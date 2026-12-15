import { NextResponse } from "next/server";
import {driveAuthorized} from "@/lib/drive/cron-auth";
import prisma from "@/lib/prisma";
import { processPendingBackups } from "@/lib/drive/backup-service";
import { withApiAuthz } from "@/lib/auth/authz";

// POST /api/internal/drive-backup — llamada por la tarea programada
// (netlify/functions/drive-backup-flush): sube los respaldos pendientes de cada
// organización con Drive conectado. Autenticada con DRIVE_BACKUP_CRON_TOKEN.
// Sin sesión de usuario: la autoriza el token de la tarea programada.
export const POST = withApiAuthz(async (request: Request) => {
    if (!driveAuthorized(request)) {
        return NextResponse.json({ error: { code: "UNAUTHORIZED" } }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    const conns = await prisma.driveConnection.findMany({ select: { organizationId: true } });
    const {weeklySlot,weeklyBackup}=await import("@/lib/drive/weekly");
    const slot=weeklySlot(new Date());
    if(slot && !conns.length)return NextResponse.json({error:"DRIVE_DISCONNECTED"},{status:503});
    if(slot && conns.length){
        try {
            if(await weeklyBackup(prisma,slot)==="uploaded"){
                console.info("[respaldo-drive] copia semanal verificada",slot);
                return NextResponse.json({weekly:slot},{headers:{"Cache-Control":"no-store"}});
            }
        } catch {
            console.error("[respaldo-drive] copia semanal fallida",slot);
            return NextResponse.json({error:"WEEKLY_FAILED"},{status:503});
        }
    }
    const deadline = Date.now() + 20000;
    let uploaded = 0, failed = 0;
    for (const c of conns) {
        const left = deadline - Date.now();
        if (left < 2000) break;
        try {
            const r = await processPendingBackups(prisma, c.organizationId, { limit: 20, deadlineMs: left - 1000 });
            if (r.status === "ok") { uploaded += r.uploaded; failed += r.failed; }
        } catch (e) {
            console.error("[respaldo-drive] organización con error", e instanceof Error ? e.name : typeof e);
        }
    }
    return NextResponse.json({ uploaded, failed }, { headers: { "Cache-Control": "no-store" } });
});

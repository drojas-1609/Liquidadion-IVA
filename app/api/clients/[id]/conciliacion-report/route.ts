import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { reconciliationReport } from "@/lib/bank-statements/reconciliation-report";
import { toXlsxNumber } from "@/lib/excel";

type Ctx = { params: Promise<{ id: string }> };
const KIND = { BANK: "Banco", WALLET: "Billetera", CARD: "Tarjeta de crédito" } as const;

// GET /api/clients/[id]/conciliacion-report?mes=aaaa-mm — reporte de conciliación en Excel (papel de trabajo).
export const GET = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    const ym = new URL(request.url).searchParams.get("mes") ?? "";
    const rows = await reconciliationReport(prisma, { organizationId, clientId: id }, ym);
    const [y, m] = ym.split("-");
    const aoa: (string | number | null)[][] = [
        [`Reporte de conciliación · ${client.name} · al ${new Date(Date.UTC(Number(y), Number(m), 0)).toISOString().slice(0, 10).split("-").reverse().join("/")}`],
        [],
        ["Cuenta del plan", "Nombre", "Tipo", "Cuentas financieras", "Saldo según extractos / resúmenes", "Saldo contable (libro diario)", "Diferencia", "Sin imputar", "Sugeridos", "Asientos del mes", "Observaciones"],
        ...rows.map((r) => [
            r.chartAccountCode, r.chartAccountName, KIND[r.kind], r.accounts.map((a) => a.label).join(" · "),
            r.statementBalance ? toXlsxNumber(r.statementBalance.toFixed(2)) : null, toXlsxNumber(r.ledgerBalance.toFixed(2)), r.difference ? toXlsxNumber(r.difference.toFixed(2)) : null,
            r.pending, r.suggested, r.accounts.map((a) => (a.entryNumber ? `N° ${a.entryNumber}` : "sin generar")).join(" · "), r.hints.join("; "),
        ]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [{ wch: 12 }, { wch: 34 }, { wch: 18 }, { wch: 44 }, { wch: 20 }, { wch: 20 }, { wch: 16 }, { wch: 11 }, { wch: 10 }, { wch: 22 }, { wch: 70 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Conciliación");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    return new NextResponse(new Uint8Array(buf), {
        status: 200,
        headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="conciliacion-${ym}.xlsx"`, "Cache-Control": "no-store" },
    });
});

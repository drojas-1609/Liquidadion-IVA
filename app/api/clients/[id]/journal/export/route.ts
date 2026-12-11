import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ValidationError } from "@/lib/auth/errors";
import { loadJournalForExport, resolveExportRange } from "@/lib/accounting/journal-export";
import { money, renderTablePdf, type PdfRow } from "@/lib/exports/pdf-table";
import { fileResponse, xlsxBytes } from "@/lib/exports/xlsx-response";
import { toXlsxNumber } from "@/lib/excel";

type Ctx = { params: Promise<{ id: string }> };
export const maxDuration = 26;
const dmy = (iso: string) => iso.split("-").reverse().join("/");

// GET /api/clients/[id]/journal/export?format=xlsx|pdf&fy=<ejercicio> | desde=aaaa-mm-dd&hasta=aaaa-mm-dd
//     [&axi=1] incluye el libro ajustado por inflación · [&resumido=1] sin detalle por ficha.
// Libro diario para volcar en los libros societarios (PDF con transporte por hoja).
export const GET = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    const sp = new URL(request.url).searchParams;
    const format = sp.get("format");
    if (format !== "xlsx" && format !== "pdf") throw new ValidationError("formato inválido", "format");
    const scope = { organizationId, clientId: id };
    const range = await resolveExportRange(prisma, scope, { fy: sp.get("fy"), desde: sp.get("desde"), hasta: sp.get("hasta") });
    const includeAdjusted = sp.get("axi") === "1", summarized = sp.get("resumido") === "1";
    const entries = await loadJournalForExport(prisma, scope, { from: range.from, to: range.to, includeAdjusted, summarized });
    const subtitle = `${client.name} · CUIT ${client.cuit} · ${range.label}${summarized ? " · resumido (sin detalle por ficha)" : ""}${includeAdjusted ? " · incluye libro ajustado por inflación" : ""}`;
    const base = `libro-diario-${client.cuit}-${range.from}-${range.to}${summarized ? "-resumido" : ""}`;
    if (format === "xlsx") {
        const rows: (string | number | null)[][] = [[`Libro diario · ${subtitle}`], [], ["Asiento", "Fecha", "Descripción", "Libro", "Código", "Cuenta", "Ficha", "Debe", "Haber"]];
        for (const e of entries) for (const l of e.lines) rows.push([e.number, dmy(e.date), e.description, e.adjusted ? "Ajustado (AXI)" : "Histórico", l.code, l.name, l.counterparty ?? "", l.debit.isZero() ? null : toXlsxNumber(l.debit.toFixed(2)), l.credit.isZero() ? null : toXlsxNumber(l.credit.toFixed(2))]);
        return fileResponse(xlsxBytes("Libro diario", rows, [8, 11, 44, 14, 14, 40, 34, 15, 15]), `${base}.xlsx`, "xlsx");
    }
    const rows: PdfRow[] = [];
    for (const e of entries) {
        rows.push({ cells: [`N° ${e.number}`, `${dmy(e.date)} · ${e.description}${e.adjusted ? " · LIBRO AJUSTADO (AXI)" : ""}`, "", ""], bold: true, rule: true });
        for (const l of e.lines) rows.push({ cells: [l.code, l.counterparty ? `${l.name} · ${l.counterparty}` : l.name, l.debit.isZero() ? "" : money(l.debit), l.credit.isZero() ? "" : money(l.credit)], indent: l.debit.isZero() ? 16 : 0, indentCols: [1], debit: l.debit, credit: l.credit });
    }
    const pdf = await renderTablePdf({
        title: "Libro diario",
        subtitle,
        columns: [{ header: "Código", width: 62 }, { header: "Asiento · Cuenta", width: 300 }, { header: "Debe", width: 80, align: "right" }, { header: "Haber", width: 80, align: "right" }],
        rows,
        transport: { debitCol: 2, creditCol: 3 },
    });
    return fileResponse(pdf, `${base}.pdf`, "pdf");
});

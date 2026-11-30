import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ValidationError } from "@/lib/auth/errors";
import { ACCOUNT_ROLE_LABEL, type AccountRole } from "@/lib/accounting/chart-models";
import { chartLevel } from "@/lib/accounting/chart-tree";
import { renderTablePdf } from "@/lib/exports/pdf-table";
import { fileResponse, xlsxBytes } from "@/lib/exports/xlsx-response";

type Ctx = { params: Promise<{ id: string }> };
const INDENT = { chapter: 0, rubro: 1, account: 2, subaccount: 3 } as const;

// GET /api/clients/[id]/accounts/export?format=xlsx|pdf — plan de cuentas del cliente.
export const GET = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    const format = new URL(request.url).searchParams.get("format");
    if (format !== "xlsx" && format !== "pdf") throw new ValidationError("formato inválido", "format");
    const accounts = await prisma.chartAccount.findMany({ where: { organizationId, clientId: id }, select: { code: true, name: true, imputable: true, active: true, role: true, legacyCode: true }, orderBy: { code: "asc" } });
    const role = (r: string | null) => (r ? ACCOUNT_ROLE_LABEL[r as AccountRole] ?? r : "");
    const today = new Date().toISOString().slice(0, 10).split("-").reverse().join("/");
    const base = `plan-de-cuentas-${client.cuit}`;
    if (format === "xlsx") {
        const rows: (string | number | null)[][] = [
            [`Plan de cuentas · ${client.name} · CUIT ${client.cuit} · al ${today}`], [],
            ["Código", "Cuenta", "Imputable", "Uso automático", "Activa", "Código anterior"],
            ...accounts.map((a) => [a.code, `${"  ".repeat(INDENT[chartLevel(a.code)])}${a.name}`, a.imputable ? "Sí" : "No", role(a.role), a.active ? "Sí" : "No", a.legacyCode ?? ""]),
        ];
        return fileResponse(xlsxBytes("Plan de cuentas", rows, [16, 60, 10, 44, 8, 16]), `${base}.xlsx`, "xlsx");
    }
    const hasLegacy = accounts.some((a) => a.legacyCode);
    const pdf = await renderTablePdf({
        title: "Plan de cuentas",
        subtitle: `${client.name} · CUIT ${client.cuit} · al ${today}`,
        // Con plan importado, se agrega la columna del código en el sistema anterior.
        columns: hasLegacy
            ? [{ header: "Código", width: 62 }, { header: "Cuenta", width: 210 }, { header: "Imput.", width: 34 }, { header: "Uso automático", width: 136 }, { header: "Cód. anterior", width: 64 }]
            : [{ header: "Código", width: 70 }, { header: "Cuenta", width: 250 }, { header: "Imput.", width: 36 }, { header: "Uso automático", width: 150 }],
        rows: accounts.map((a) => ({ cells: [a.code, a.name + (a.active ? "" : " (inactiva)"), a.imputable ? "Sí" : "", role(a.role), ...(hasLegacy ? [a.legacyCode ?? ""] : [])], bold: !a.imputable, indent: INDENT[chartLevel(a.code)] * 8 })),
    });
    return fileResponse(pdf, `${base}.pdf`, "pdf");
});

import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ValidationError } from "@/lib/auth/errors";
import { loadOpeningLines, saveOpening } from "@/lib/accounting/fiscal-years";
import { parseAmount, parseOpeningSheet, type Ledger, type OpeningLineInput } from "@/lib/accounting/opening";
import { normalizeCuit } from "@/lib/cuit";

type Ctx = { params: Promise<{ id: string; fyId: string }> };
const MAX_LINES = 5_000;
const MAX_FILE = 2 * 1024 * 1024;
const ledgerOf = (v: unknown): Ledger => {
    if (v === "HISTORIC" || v === "ADJUSTED") return v;
    throw new ValidationError("libro inválido", "ledger");
};
const out = (lines: readonly OpeningLineInput[]) => lines.map((l) => ({ accountCode: l.accountCode, debit: l.debit.toFixed(2), credit: l.credit.toFixed(2), cuit: l.cuit, name: l.name }));

// GET /api/clients/[id]/fiscal-years/[fyId]/opening?ledger=HISTORIC|ADJUSTED — saldos guardados.
export const GET = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    const ledger = ledgerOf(new URL(request.url).searchParams.get("ledger"));
    return NextResponse.json({ lines: out(await loadOpeningLines(prisma, { organizationId, clientId: id }, fyId, ledger)) });
});

// PUT { ledger, lines: [{ accountCode, debit, credit, cuit?, name? }] } — graba o reemplaza la apertura del libro.
export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b) || !Array.isArray(b.lines)) throw new ValidationError("datos inválidos", "lines");
    const ledger = ledgerOf(b.ledger);
    if (b.lines.length > MAX_LINES) throw new ValidationError(`Hasta ${MAX_LINES} líneas.`, "lines");
    const lines: OpeningLineInput[] = b.lines.map((raw: unknown, i: number) => {
        const r = (raw ?? {}) as Record<string, unknown>;
        const debit = parseAmount(r.debit), credit = parseAmount(r.credit);
        if (typeof r.accountCode !== "string" || !/^[0-9][0-9.\- ]{0,38}$/.test(r.accountCode) || debit === null || credit === null || debit.isNegative() || credit.isNegative()) throw new ValidationError(`Línea ${i + 1}: cuenta o importe inválido.`, "lines");
        let cuit: string | null = null;
        if (typeof r.cuit === "string" && r.cuit.trim() !== "") {
            const c = normalizeCuit(r.cuit);
            if (!c.ok) throw new ValidationError(`Línea ${i + 1}: CUIT inválido.`, "lines");
            cuit = c.value.replace(/-/g, "");
        }
        return { accountCode: r.accountCode, debit, credit, cuit, name: typeof r.name === "string" ? r.name.slice(0, 200) : null };
    });
    const r = await prisma.$transaction((tx) => saveOpening(tx, { organizationId, clientId: id, profileId }, fyId, ledger, lines.filter((l) => !l.debit.isZero() || !l.credit.isZero())), { timeout: 20_000, maxWait: 5_000 });
    return NextResponse.json(r);
});

// POST { file (base64), name } — lee la planilla de saldos (Excel o CSV) y devuelve las líneas; no graba.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b.file !== "string" || b.file.length > Math.ceil((MAX_FILE * 4) / 3) + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.file)) throw new ValidationError("Adjuntá la planilla (Excel o CSV, hasta 2 MB).", "file");
    const name = typeof b.name === "string" ? b.name.toLowerCase() : "";
    let rows: unknown[][];
    try {
        const buf = Buffer.from(b.file, "base64");
        // sheetRows: lee como máximo esas filas (un archivo con un rango declarado enorme no consume memoria de más).
        const opts = { sheetRows: MAX_LINES + 50, cellFormula: false, cellHTML: false, cellStyles: false } as const;
        const wb = name.endsWith(".csv") ? XLSX.read(buf.toString("utf8"), { ...opts, type: "string", raw: true }) : XLSX.read(buf, { ...opts, type: "buffer" });
        const ws = wb.Sheets[wb.SheetNames[0]];
        rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: "" }).slice(0, MAX_LINES + 50);
    } catch {
        throw new ValidationError("No se pudo leer la planilla: usá Excel (.xlsx) o CSV.", "file");
    }
    const parsed = parseOpeningSheet(rows);
    // Plan importado de otro sistema: los códigos anteriores se muestran con el código de la app.
    const plan = await prisma.chartAccount.findMany({ where: { organizationId, clientId: id }, select: { code: true, legacyCode: true } });
    const codes = new Set(plan.map((a) => a.code));
    const legacy = new Map(plan.filter((a) => a.legacyCode).map((a) => [a.legacyCode!, a.code]));
    const lines = parsed.lines.map((l) => (codes.has(l.accountCode) || !legacy.has(l.accountCode) ? l : { ...l, accountCode: legacy.get(l.accountCode)! }));
    return NextResponse.json({ lines: out(lines), issues: parsed.issues.slice(0, 50) });
});

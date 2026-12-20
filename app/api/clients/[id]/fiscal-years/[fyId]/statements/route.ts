import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ValidationError } from "@/lib/auth/errors";
import { PdfLimitError, looksLikePdf, pdfRows } from "@/lib/bank-statements/pdf-rows";
import { readComparativePdf } from "@/lib/eecc/comparative-pdf";
import { readEntityFromPdf } from "@/lib/eecc/entity-pdf";
import { classifyEntry, confirmComparative, deleteComparative, importComparativePdf, loadPdfMeta, loadStatements, saveComparativeLines, saveNoteText } from "@/lib/eecc/statements-service";
import { statementsPdf, statementsPdfFinal } from "@/lib/eecc/statements-pdf";
import { assertNotIssued, issueStatements, issuedPdf, markReviewed, revokeIssue, savePreCloseItem, unmarkReviewed } from "@/lib/eecc/issuance-service";
import { approveMemoria, saveMemoria, unapproveMemoria } from "@/lib/eecc/memoria-service";
import { issueAuditReport, revokeAuditReportDate, saveAuditReport } from "@/lib/eecc/audit-report-service";
import { statementsWorkbook } from "@/lib/eecc/statements-export";
import { inventoryBookPdf } from "@/lib/eecc/inventory-book-service";

type Ctx = { params: Promise<{ id: string; fyId: string }> };
// El PDF viaja en base64 dentro del JSON (+33 %): 4 MB quedan bajo el límite de cuerpo de Netlify (~6 MB).
const MAX_FILE = 4 * 1024 * 1024;

// GET /api/clients/[id]/fiscal-years/[fyId]/statements — estados básicos, evolución del PN, anexos, notas 4 y 5, controles y comparativo; ?format=xlsx descarga el Excel y ?format=pdf el PDF para la firma: el EMITIDO vigente si lo hay, si no el BORRADOR (&draft=1 fuerza el borrador, &version=N baja una versión emitida).
export const GET = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    const params = new URL(request.url).searchParams;
    const format = params.get("format");
    if (format === "libro") {
        // Libro Inventarios y Balances (E7b); &folio=N: primer folio libre del libro rubricado.
        const raw = params.get("folio") ?? "1";
        if (!/^\d{1,5}$/.test(raw) || Number(raw) < 1) throw new ValidationError("folio inválido", "folio");
        const book = await inventoryBookPdf(prisma, { organizationId, clientId: id }, fyId, Number(raw));
        return new NextResponse(new Uint8Array(book.pdf), {
            headers: {
                "Content-Type": "application/pdf",
                "Content-Disposition": `attachment; filename="inventarios-y-balances-${book.endDate}${book.issued ? "" : "-borrador"}.pdf"`,
                "Cache-Control": "no-store",
            },
        });
    }
    if (format === "pdf" && params.get("draft") !== "1") {
        const raw = params.get("version");
        const version = raw && /^\d{1,4}$/.test(raw) ? Number(raw) : null;
        if (raw && version === null) throw new ValidationError("versión inválida", "version");
        const issued = await prisma.$transaction((tx) => issuedPdf(tx, { organizationId, clientId: id }, fyId, version), { timeout: 30_000, maxWait: 5_000 });
        if (issued) {
            return new NextResponse(new Uint8Array(issued.bytes), {
                headers: {
                    "Content-Type": "application/pdf",
                    "Content-Disposition": `attachment; filename="eecc-${issued.endDate}-v${issued.version}${issued.revoked ? "-anulada" : ""}.pdf"`,
                    "Cache-Control": "no-store",
                },
            });
        }
        if (version !== null) throw new ValidationError("esa versión no existe", "version");
    }
    if (format === "pdf") {
        const { view, meta } = await prisma.$transaction(async (tx) => {
            const v = await loadStatements(tx, { organizationId, clientId: id }, fyId);
            return { view: v, meta: await loadPdfMeta(tx, { organizationId, clientId: id }, v) };
        }, { timeout: 30_000, maxWait: 5_000 });
        const pdf = await statementsPdf({ paper: view.paper, equity: view.equity, annexes: view.annexes, cashFlow: view.cashFlow, relatedParties: view.relatedParties, notes: view.notes, memoria: view.memoria, auditReport: view.auditReport }, meta);
        return new NextResponse(new Uint8Array(pdf), {
            headers: {
                "Content-Type": "application/pdf",
                "Content-Disposition": `attachment; filename="eecc-borrador-${view.fiscalYear.endDate}.pdf"`,
                "Cache-Control": "no-store",
            },
        });
    }
    const view = await prisma.$transaction((tx) => loadStatements(tx, { organizationId, clientId: id }, fyId), { timeout: 30_000, maxWait: 5_000 });
    if (format !== "xlsx") return NextResponse.json(view);
    const client = await prisma.client.findFirst({ where: { id, organizationId }, select: { name: true } });
    const buf = statementsWorkbook(view.paper, { equity: view.equity, annexes: view.annexes, cashFlow: view.cashFlow, relatedParties: view.relatedParties, notes: view.notes }, { client: client?.name ?? "", fiscalYear: view.fiscalYear.name, number: view.fiscalYear.number, startDate: view.fiscalYear.startDate, endDate: view.fiscalYear.endDate });
    return new NextResponse(new Uint8Array(buf), {
        headers: {
            "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="estados-${view.fiscalYear.endDate}.xlsx"`,
            "Cache-Control": "no-store",
        },
    });
});

/** Lee el PDF fuera de la transacción (puede tardar hasta el límite del lector). */
async function readPdf(b: Record<string, unknown>) {
    if (typeof b.file !== "string" || b.file.length > Math.ceil((MAX_FILE * 4) / 3) + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.file)) throw new ValidationError("Adjuntá el PDF de los EECC del ejercicio anterior (hasta 4 MB).", "file");
    const bytes = new Uint8Array(Buffer.from(b.file, "base64"));
    if (bytes.length === 0 || !looksLikePdf(bytes)) throw new ValidationError("El archivo no es un PDF.", "file");
    let rows;
    try {
        rows = await pdfRows(bytes);
    } catch (e) {
        if (e instanceof PdfLimitError) throw new ValidationError(e.message, "file");
        throw new ValidationError("El archivo no es un PDF legible.", "file");
    }
    const name = typeof b.name === "string" ? b.name.slice(0, 200) : "";
    return { name, sha256: createHash("sha256").update(bytes).digest("hex"), reading: readComparativePdf(rows), entity: readEntityFromPdf(rows) };
}

// POST … | { action: "pre_close", code, state, justification } | { action: "review" } | { action: "unreview" } | { action: "issue" } | { action: "revoke_issue", reason }
// Con una emisión vigente sólo se admite anularla: el resto de las acciones lo rechaza.
// POST { action: "import", file (base64), name } | { action: "save", lines } | { action: "confirm" } | { action: "classify", entryId, category } | { action: "note", noteKey, body | null } | { action: "memoria", texts } | { action: "memoria_approve", approvedOn } | { action: "memoria_unapprove" } | { action: "audit_report", decisions } | { action: "audit_report_date", reportDate } | { action: "audit_report_revoke" }
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new ValidationError("datos inválidos", "action");
    const s = { organizationId, clientId: id, profileId };
    if (b.action !== "revoke_issue") await prisma.$transaction((tx) => assertNotIssued(tx, s, fyId), { timeout: 30_000, maxWait: 5_000 });
    switch (b.action) {
        case "pre_close": return NextResponse.json(await prisma.$transaction((tx) => savePreCloseItem(tx, s, fyId, b), { timeout: 30_000, maxWait: 5_000 }));
        case "review": return NextResponse.json(await prisma.$transaction(async (tx) => {
            const view = await loadStatements(tx, { organizationId, clientId: id }, fyId);
            return markReviewed(tx, s, fyId, view.issuance);
        }, { timeout: 30_000, maxWait: 5_000 }));
        case "unreview": return NextResponse.json(await prisma.$transaction((tx) => unmarkReviewed(tx, s, fyId), { timeout: 30_000, maxWait: 5_000 }));
        case "issue": return NextResponse.json(await prisma.$transaction(async (tx) => {
            // Cifras, textos y PDF salen del mismo momento: lo que se guarda es lo que se emitió.
            const view = await loadStatements(tx, { organizationId, clientId: id }, fyId);
            const meta = await loadPdfMeta(tx, { organizationId, clientId: id }, view);
            const papers = { paper: view.paper, equity: view.equity, annexes: view.annexes, cashFlow: view.cashFlow, relatedParties: view.relatedParties, notes: view.notes };
            const pdf = await statementsPdfFinal({ ...papers, memoria: view.memoria, auditReport: view.auditReport }, meta);
            return issueStatements(tx, s, fyId, view.issuance, { papers, memoria: view.memoria, auditReport: view.auditReport, meta }, pdf);
        }, { timeout: 60_000, maxWait: 5_000 }));
        case "revoke_issue": return NextResponse.json(await prisma.$transaction((tx) => revokeIssue(tx, s, fyId, b.reason), { timeout: 30_000, maxWait: 5_000 }));
        case "import": {
            const file = await readPdf(b);
            return NextResponse.json(await prisma.$transaction((tx) => importComparativePdf(tx, s, fyId, file), { timeout: 30_000, maxWait: 5_000 }));
        }
        case "save": return NextResponse.json(await prisma.$transaction((tx) => saveComparativeLines(tx, s, fyId, b), { timeout: 30_000, maxWait: 5_000 }));
        case "confirm": return NextResponse.json(await prisma.$transaction((tx) => confirmComparative(tx, s, fyId), { timeout: 30_000, maxWait: 5_000 }));
        case "classify": return NextResponse.json(await prisma.$transaction((tx) => classifyEntry(tx, s, fyId, b), { timeout: 30_000, maxWait: 5_000 }));
        case "note": return NextResponse.json(await prisma.$transaction((tx) => saveNoteText(tx, s, fyId, b), { timeout: 30_000, maxWait: 5_000 }));
        case "memoria": return NextResponse.json(await prisma.$transaction((tx) => saveMemoria(tx, s, fyId, b.texts), { timeout: 30_000, maxWait: 5_000 }));
        case "memoria_approve": return NextResponse.json(await prisma.$transaction(async (tx) => {
            // La huella se calcula con las cifras y los textos al momento de aprobar.
            const view = await loadStatements(tx, { organizationId, clientId: id }, fyId);
            return approveMemoria(tx, s, fyId, b, view.memoria);
        }, { timeout: 30_000, maxWait: 5_000 }));
        case "memoria_unapprove": return NextResponse.json(await prisma.$transaction((tx) => unapproveMemoria(tx, s, fyId), { timeout: 30_000, maxWait: 5_000 }));
        case "audit_report": return NextResponse.json(await prisma.$transaction(async (tx) => {
            const view = await loadStatements(tx, { organizationId, clientId: id }, fyId);
            return saveAuditReport(tx, s, fyId, b.decisions, view.auditReport);
        }, { timeout: 30_000, maxWait: 5_000 }));
        case "audit_report_date": return NextResponse.json(await prisma.$transaction(async (tx) => {
            // La huella y la fecha mínima se calculan con las cifras y los textos al momento de fechar.
            const view = await loadStatements(tx, { organizationId, clientId: id }, fyId);
            return issueAuditReport(tx, s, fyId, b, view.auditReport);
        }, { timeout: 30_000, maxWait: 5_000 }));
        case "audit_report_revoke": return NextResponse.json(await prisma.$transaction((tx) => revokeAuditReportDate(tx, s, fyId), { timeout: 30_000, maxWait: 5_000 }));
        default: throw new ValidationError("acción inválida", "action");
    }
});

// DELETE — borra las cifras cargadas del ejercicio anterior.
export const DELETE = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    return NextResponse.json(await prisma.$transaction(async (tx) => {
        await assertNotIssued(tx, { organizationId, clientId: id }, fyId);
        return deleteComparative(tx, { organizationId, clientId: id, profileId }, fyId);
    }, { timeout: 30_000, maxWait: 5_000 }));
});

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { ConflictError } from "@/lib/auth/errors";
import { acceptIndexRevision, loadIndexOverview, runIndexImport } from "@/lib/eecc/facpce-index-service";
import { SERIES, syntheticWorkbook } from "../helpers/facpce-index-synth";

/**
 * Índices FACPCE (E2a) contra un PostgreSQL 17 LOCAL Y DESCARTABLE, con una
 * planilla SINTÉTICA y una página de FACPCE simulada (no se sale a internet).
 * La serie es global: esta prueba vacía las tablas de índices de la base local.
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG = "org_e2_indices";
const PROFILE = "00000000-0000-4000-8000-0000000000e2";
const actor = { profileId: PROFILE, organizationId: ORG };
const FILE = "https://www.facpce.org.ar/wp-content/uploads/2031/02/Indice-FACPCE-Res.-JG-539-18-2031-01.xlsx";

/** Simula el sitio de FACPCE: la página con el enlace y la planilla indicada. */
function fakeFacpce(file: Buffer | null, opts: { page?: string; status?: number } = {}): typeof fetch {
    return (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://www.facpce.org.ar/indices-facpce/") return new Response(opts.page ?? `<a href="${FILE}">Indice</a>`, { status: 200 });
        if (url === FILE && file) return new Response(new Uint8Array(file), { status: opts.status ?? 200 });
        return new Response("no", { status: 404 });
    }) as typeof fetch;
}

describe.skipIf(!raw)("índices FACPCE en PostgreSQL", () => {
    let db: PrismaClient;
    async function cleanup() {
        await db.facpceIndex.deleteMany({});
        await db.facpceIndexImport.deleteMany({});
        await db.auditLog.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "indices.sintetico@example.invalid" } });
        await db.organization.create({ data: { id: ORG, name: "ORG SINTETICA INDICES" } });
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("primera lectura: carga la serie con el valor exacto y registra la fuente", async () => {
        const r = await runIndexImport(db, { trigger: "SCHEDULED", fetcher: fakeFacpce(syntheticWorkbook(SERIES.slice(0, 12))) });
        expect(r).toMatchObject({ status: "OK", added: 12, lastMonth: "2030-12", pendingMonth: null });
        const first = await db.facpceIndex.findUniqueOrThrow({ where: { month: "2030-01" } });
        expect(first.value.toString()).toBe("100.123456789012");
        const imp = await db.facpceIndexImport.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
        expect([imp.sourceUrl, imp.sha256?.length, imp.trigger, imp.actorProfileId]).toEqual([FILE, 64, "SCHEDULED", null]);
    });

    it("volver a leer la misma planilla no agrega nada", async () => {
        const r = await runIndexImport(db, { trigger: "SCHEDULED", fetcher: fakeFacpce(syntheticWorkbook(SERIES.slice(0, 12))) });
        expect([r.status, r.added]).toEqual(["OK", 0]);
        expect(await db.facpceIndex.count()).toBe(12);
    });

    it("mes nuevo y un mes revisado: agrega el nuevo y deja la revisión para el estudio", async () => {
        const revised = SERIES.map((r) => (r[0] === 2030 && r[1] === 5 ? [2030, 5, 108.8] : r)) as typeof SERIES;
        const r = await runIndexImport(db, { trigger: "MANUAL", actor, fetcher: fakeFacpce(syntheticWorkbook(revised)) });
        expect(r).toMatchObject({ status: "OK", added: 1, lastMonth: "2031-01", pendingMonth: "2031-02", nextPublication: "2031-03-16" });
        expect(r.discrepancies).toEqual([{ month: "2030-05", stored: "108.75", published: "108.8" }]);
        expect((await db.facpceIndex.findUniqueOrThrow({ where: { month: "2030-05" } })).value.toString()).toBe("108.75");
        const audit = await db.auditLog.findFirstOrThrow({ where: { organizationId: ORG, action: "eecc.index_import" } });
        expect(audit.metadata).toEqual({ added: 1, discrepancies: 1 });
        const o = await loadIndexOverview(db);
        expect([o.indices[0].month, o.pendingMonth, o.nextPublication, o.discrepancies.length]).toEqual(["2031-01", "2031-02", "2031-03-16", 1]);
    });

    it("aceptar la revisión guarda el valor anterior; un mes sin revisión se rechaza", async () => {
        await db.$transaction((tx) => acceptIndexRevision(tx, actor, { month: "2030-05" }));
        const m = await db.facpceIndex.findUniqueOrThrow({ where: { month: "2030-05" } });
        expect([m.value.toString(), m.previousValue?.toString(), m.revisedAt !== null]).toEqual(["108.8", "108.75", true]);
        expect((await loadIndexOverview(db)).discrepancies).toEqual([]);
        await expect(db.$transaction((tx) => acceptIndexRevision(tx, actor, { month: "2030-06" }))).rejects.toThrow(ConflictError);
    });

    it("una lectura fallida queda registrada y no toca la serie", async () => {
        const before = await db.facpceIndex.count();
        const a = await runIndexImport(db, { trigger: "SCHEDULED", fetcher: fakeFacpce(null, { page: "<p>sin enlaces</p>" }) });
        expect([a.status, a.errorCode]).toEqual(["FAILED", "LINK_NOT_FOUND"]);
        const b = await runIndexImport(db, { trigger: "SCHEDULED", fetcher: fakeFacpce(syntheticWorkbook(SERIES), { status: 503 }) });
        expect([b.status, b.errorCode]).toEqual(["FAILED", "DOWNLOAD"]);
        const c = await runIndexImport(db, { trigger: "SCHEDULED", fetcher: fakeFacpce(syntheticWorkbook(SERIES, { header: ["MES", "OTRO"] })) });
        expect([c.status, c.errorCode]).toEqual(["FAILED", "LAYOUT"]);
        expect(await db.facpceIndex.count()).toBe(before);
        expect((await loadIndexOverview(db)).lastImport).toMatchObject({ status: "FAILED", error: "la planilla de FACPCE cambió de formato" });
    });

    it("la base rechaza meses o valores fuera de formato", async () => {
        const imp = await db.facpceIndexImport.findFirstOrThrow({ where: { status: "OK" } });
        await expect(db.$executeRawUnsafe(`INSERT INTO "FacpceIndex" ("month","value","importId") VALUES ('2030-13', 1, '${imp.id}')`)).rejects.toThrow(/FacpceIndex_values_check/);
        await expect(db.$executeRawUnsafe(`INSERT INTO "FacpceIndex" ("month","value","importId") VALUES ('2040-01', 0, '${imp.id}')`)).rejects.toThrow(/FacpceIndex_values_check/);
        await expect(db.$executeRawUnsafe(`INSERT INTO "FacpceIndexImport" ("id","trigger","status") VALUES ('x1','MANUAL','OK')`)).rejects.toThrow(/FacpceIndexImport_values_check/);
    });
});

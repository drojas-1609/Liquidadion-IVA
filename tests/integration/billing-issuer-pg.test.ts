import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ default: {} }));
import { chooseIssuerPoint, issuerViews, verifyIssuer } from "@/lib/arca-billing/issuer";
import type { IssuerCheck } from "@/lib/arca-billing/issuer-check";

const url = process.env.PR17_LOCAL_PG_URL;
const local = url && /@(127\.0\.0\.1|localhost)[:/]/.test(url) ? url : null;

describe.skipIf(!local)("alta de emisores en PostgreSQL", () => {
    const db = new PrismaClient({ datasources: { db: { url: local ?? "postgresql://x" } } });
    const profile = "eeeeeeee-0000-4000-8000-0000000000e1", REP = "20111111112", NEW_REP = "30222222223";
    const scope = { organizationId: "org_issuer", clientId: "cli_issuer", targetCuit: "27333333334" };
    const says = (result: IssuerCheck) => async () => result;
    const ok = (...points: number[]) => says({ kind: "RESULT", status: "OK", points });
    const clean = async () => { await db.auditLog.deleteMany({ where: { organizationId: scope.organizationId } }).catch(() => {}); await db.client.deleteMany({ where: { organizationId: scope.organizationId } }); };

    beforeAll(async () => {
        await clean();
        await db.profile.upsert({ where: { id: profile }, create: { id: profile, email: "emisor@example.invalid" }, update: {} });
        await db.organization.upsert({ where: { id: scope.organizationId }, create: { id: scope.organizationId, name: "Sintética" }, update: {} });
        await db.client.create({ data: { id: scope.clientId, organizationId: scope.organizationId, name: "EMISOR SINTETICO", cuit: "27-33333333-4", condition: "Monotributo" } });
    });
    afterAll(async () => { await clean(); await db.$disconnect(); });

    it("guarda lo que dice ARCA, exige un punto informado y lo suelta si deja de estar", async () => {
        await verifyIssuer(scope, profile, "WSFE", ok(3, 7), REP, db);
        await expect(chooseIssuerPoint(scope, profile, "WSFE", 4, REP, db)).rejects.toThrow(/ya no está disponible/);
        await chooseIssuerPoint(scope, profile, "WSFE", 7, REP, db);
        await verifyIssuer(scope, profile, "WSFE", ok(3, 7, 9), REP, db);
        expect((await issuerViews(scope, REP, db))[0]).toMatchObject({ service: "WSFE", status: "OK", points: [3, 7, 9], point: 7 });
        await verifyIssuer(scope, profile, "WSFE", ok(3), REP, db);
        expect((await issuerViews(scope, REP, db))[0].point).toBeNull();
    });
    it("un error pasajero no borra lo comprobado", async () => {
        await expect(verifyIssuer(scope, profile, "WSFE", says({ kind: "ERROR", code: "TIMEOUT" }), REP, db)).rejects.toThrow(/TIMEOUT/);
        expect((await issuerViews(scope, REP, db))[0].status).toBe("OK");
    });
    it("al cambiar el certificado o el CUIT del cliente hay que comprobar de nuevo", async () => {
        expect(await issuerViews(scope, NEW_REP, db)).toEqual([]);
        expect(await issuerViews({ ...scope, targetCuit: "27444444445" }, REP, db)).toEqual([]);
        await expect(chooseIssuerPoint(scope, profile, "WSFE", 3, NEW_REP, db)).rejects.toThrow();
    });
    it("otra organización no lo ve ni lo cambia, y la base rechaza un punto no informado", async () => {
        const other = { ...scope, organizationId: "org_otra" };
        expect(await issuerViews(other, REP, db)).toEqual([]);
        await expect(chooseIssuerPoint(other, profile, "WSFE", 3, REP, db)).rejects.toThrow();
        await expect(db.billingIssuer.updateMany({ where: { clientId: scope.clientId }, data: { point: 99 } })).rejects.toThrow();
    });
});

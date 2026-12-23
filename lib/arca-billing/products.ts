import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import prisma from "../prisma";
import { recordAudit } from "../auth/audit";
import { ConflictError, NotFoundError, ValidationError } from "../auth/errors";
import { VAT_CONDITION_RI } from "../arca/catalogs";
import { clientConditionCode } from "../client-condition";
import { profileActivities } from "../iibb/fiscal-activities";
import { PRODUCT_VAT, type ProductInput, type ProductView } from "./product-types";

export interface ClientScope { organizationId: string; clientId: string }
type Db = Pick<PrismaClient, "client"> | Prisma.TransactionClient;

/** Actividades de la ficha: las de ARCA clasifican el IVA; las del padrón provincial o NAES, IIBB. Son códigos distintos. */
export async function billingActivities(scope: ClientScope, db: Db = prisma) {
    const client = await db.client.findFirst({
        where: { id: scope.clientId, organizationId: scope.organizationId },
        select: { condition: true, iibbRegistration: true, jurisdictions: { select: { jurisdictionCode: true } }, activities: { select: { nomenclator: true, nomenclatorJurisdiction: true, code: true, description: true }, orderBy: { code: "asc" } } },
    });
    if (!client) throw new NotFoundError();
    const view = (a: { code: string; description: string }) => ({ code: a.code, description: a.description });
    return {
        discriminatesVat: clientConditionCode(client.condition) === VAT_CONDITION_RI,
        arca: client.activities.filter((a) => a.nomenclator === "ARCA").map(view),
        iibb: profileActivities(client).map(view),
    };
}

const SELECT = { id: true, name: true, kind: true, vat: true, activityCode: true, iibbActivityCode: true, active: true } as const;
export async function productViews(scope: ClientScope, db: Pick<PrismaClient, "billingProduct"> = prisma): Promise<ProductView[]> {
    return await db.billingProduct.findMany({ where: { clientId: scope.clientId, organizationId: scope.organizationId }, select: SELECT, orderBy: [{ active: "desc" }, { name: "asc" }] }) as ProductView[];
}

/** Valida contra la ficha: sin actividad no se puede vender, porque la venta quedaría sin clasificar. */
export async function checkClassification(scope: ClientScope, input: Pick<ProductInput, "vat" | "activityCode" | "iibbActivityCode">, db: Db = prisma): Promise<void> {
    const { discriminatesVat, arca, iibb } = await billingActivities(scope, db);
    if (discriminatesVat ? !input.vat || !PRODUCT_VAT.includes(input.vat) : input.vat !== null) throw new ValidationError(discriminatesVat ? "Elegí el IVA." : "Este cliente no discrimina IVA.", "vat");
    if (input.activityCode === null ? arca.length > 0 || discriminatesVat : !arca.some((a) => a.code === input.activityCode))
        throw new ValidationError(arca.length ? "Elegí la actividad para IVA." : "La ficha del cliente no tiene actividades de ARCA: cargalas primero.", "activityCode");
    if (input.iibbActivityCode === null ? iibb.length > 0 : !iibb.some((a) => a.code === input.iibbActivityCode)) throw new ValidationError("Elegí la actividad para Ingresos Brutos.", "iibbActivityCode");
}

export async function saveProduct(scope: ClientScope, profileId: string, input: ProductInput, db: PrismaClient = prisma): Promise<void> {
    const name = input.name.trim(), { organizationId, clientId } = scope;
    if (!name || name.length > 200) throw new ValidationError("Escribí el nombre del producto o servicio.", "name");
    if (input.kind !== "PRODUCT" && input.kind !== "SERVICE") throw new ValidationError("Elegí si es producto o servicio.", "kind");
    await db.$transaction(async (tx) => {
        await checkClassification(scope, input, tx);
        if (await tx.billingProduct.count({ where: { clientId, organizationId, name: { equals: name, mode: "insensitive" }, NOT: { id: input.id ?? "" } } })) throw new ConflictError("Ya hay un producto o servicio con ese nombre.");
        const data = { name, kind: input.kind, vat: input.vat, activityCode: input.activityCode, iibbActivityCode: input.iibbActivityCode, active: input.active };
        if (input.id) { if (!(await tx.billingProduct.updateMany({ where: { id: input.id, clientId, organizationId }, data })).count) throw new NotFoundError(); }
        else await tx.billingProduct.create({ data: { ...data, clientId, organizationId } });
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "client.billing_product", targetType: "Client", targetId: clientId, metadata: { change: input.id ? "UPDATE" : "CREATE" } });
    });
}

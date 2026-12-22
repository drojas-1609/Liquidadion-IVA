import { lookupCuitFrom } from "./invoice-counterparty-lookup";

export function supplierAccountCuit(docType: number | null, docNumber: string | null) {
    return lookupCuitFrom(docType, docNumber ?? "")?.replaceAll("-", "") ?? null;
}

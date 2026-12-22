type Activity = { nomenclator: string; nomenclatorJurisdiction: string; code: string };
type Profile = { iibbRegistration: string | null; jurisdictions: { jurisdictionCode: string }[] };
export const fiscalFields = { nomenclator: true, nomenclatorJurisdiction: true, code: true } as const;
export const fiscalProfile = { iibbRegistration: true, jurisdictions: { select: { jurisdictionCode: true } } } as const;

// La clasificación de ventas usa una sola familia de códigos. Nunca convertir CLAE por semejanza.
export function fiscalActivities<T extends Activity>(rows: T[], registration: string | null, codes: string[]): T[] {
    if (registration !== "CONVENIO_MULTILATERAL" && codes.length === 1) {
        const local = rows.filter(a => a.nomenclator === "PROVINCIAL" && a.nomenclatorJurisdiction === codes[0]);
        if (local.length) return local;
    }
    return rows.filter(a => a.nomenclator === "NAES");
}
export function profileActivities<T extends Activity>(client: Profile & { activities: T[] }) {
    return fiscalActivities(client.activities, client.iibbRegistration, client.jurisdictions.map(j => j.jurisdictionCode));
}
export function fiscalRows<T extends Activity & { client: Profile }>(rows: T[]) {
    return rows.length ? profileActivities({ ...rows[0].client, activities: rows }) : [];
}

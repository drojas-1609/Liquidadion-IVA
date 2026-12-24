import "server-only";
import prisma from "@/lib/prisma";
import { parseConstancia } from "@/lib/arca-constancia/parse";
import { pdfText } from "@/lib/arca-constancia/pdf-text";
import { readLatestBackup } from "@/lib/drive/backup-service";
import type { IssuerScope } from "./issuer";

export interface PrintSuggestion { grossIncome: string; activityStart: string; note: string }

/** Propone los datos impresos que la ficha no tiene, desde la constancia ya guardada. El titular los confirma. */
export async function suggestPrint(scope: IssuerScope): Promise<PrintSuggestion> {
    const { organizationId, clientId, targetCuit } = scope;
    const client = await prisma.client.findFirst({ where: { id: clientId, organizationId }, select: { iibbRegistration: true, jurisdictions: { select: { jurisdictionCode: true } } } });
    const registration = client?.iibbRegistration, codes = client?.jurisdictions.map((j) => j.jurisdictionCode) ?? [];
    // shortcut: sólo Santa Cruz (920) usa el CUIT como número de inscripción; sumar otra provincia cuando se confirme.
    const grossIncome = registration === "EXENTO" ? "Exento" : (registration === "LOCAL" || registration === "SIMPLIFICADO") && codes.length === 1 && codes[0] === "920" ? targetCuit : "";
    const done = (activityStart: string, note: string): PrintSuggestion => ({ grossIncome, activityStart, note });
    try {
        const bytes = await readLatestBackup(prisma, scope, "arca-constancia");
        if (!bytes) return done("", "Para completar el inicio de actividades, cargá la constancia de ARCA en la ficha del cliente.");
        const { cuit, startedOn } = parseConstancia(await pdfText(bytes));
        if (cuit.replace(/\D/g, "") !== targetCuit || !startedOn) return done("", "La constancia guardada no informa el inicio de actividades: completalo a mano.");
        if (startedOn.length === 7) return done("", `La constancia informa sólo el mes de la actividad más antigua (${startedOn.slice(5)}/${startedOn.slice(0, 4)}): completá la fecha exacta.`);
        return done(startedOn, "La fecha es la de inicio que figura en la constancia del Monotributo. Si el cliente empezó antes, corregila.");
    } catch {
        return done("", "No se pudo leer la constancia guardada: completá el inicio de actividades a mano.");
    }
}

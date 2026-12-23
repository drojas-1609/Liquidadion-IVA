import "server-only";
import type { Prisma } from "@prisma/client";
import { ConflictError } from "./auth/errors";

/**
 * Percepción de IIBB que no entró en la DDJJ de su mes y se computa en uno
 * posterior (pedido del estudio, 23/12/2026). El comprobante y su IVA no se
 * mueven: la original queda EXCLUIDA en su período y en el de destino se crea un
 * registro manual aprobado, con la fecha y los datos originales. El respaldo de
 * la copia empieza con «PER#<id de la original> » (como «MOV#» en los extractos).
 */
const MARK = "PER#";

export const carryEvidence = (sourceId: string, text: string) => `${MARK}${sourceId} ${text}`.slice(0, 240);

/** Id de la percepción original si el respaldo es el de una copia; null si no. */
export const carriedFrom = (evidence: string | null | undefined): string | null => /^PER#([a-z0-9_]+) /i.exec(evidence ?? "")?.[1] ?? null;

/** Respaldo sin la marca, para mostrar. */
export const carryText = (evidence: string | null) => (carriedFrom(evidence) ? evidence!.slice(evidence!.indexOf(" ") + 1) : evidence);

export const monthLabel = (p: { month: number; year: number }) => `${String(p.month).padStart(2, "0")}/${p.year}`;

/** La original no puede volver a computarse, cambiar ni borrarse mientras exista la copia: se tomaría dos veces. */
export async function assertNotCarried(tx: Pick<Prisma.TransactionClient, "taxRecord">, organizationId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const copy = await tx.taxRecord.findFirst({
        where: { organizationId, OR: ids.map((id) => ({ evidence: { startsWith: carryEvidence(id, "") } })) },
        select: { period: { select: { month: true, year: true } } },
    });
    if (copy) throw new ConflictError(`Esta percepción de IIBB ya se computa en ${monthLabel(copy.period)}. Para cambiarla, eliminá primero la de ese período.`);
}

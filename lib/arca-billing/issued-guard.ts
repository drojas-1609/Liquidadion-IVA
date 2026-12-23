import "server-only";
import type { Prisma } from "@prisma/client";
import { ConflictError } from "../auth/errors";

/** Un comprobante autorizado por ARCA no se edita ni se elimina: se corrige con una nota. La base también lo impide (FK RESTRICT). */
export async function assertNotIssued(tx: Pick<Prisma.TransactionClient, "issuedVoucher">, invoiceId: string): Promise<void> {
    if (await tx.issuedVoucher.count({ where: { invoiceId } })) throw new ConflictError("Este comprobante se emitió en ARCA desde la app: no se puede modificar ni eliminar. Para corregirlo, emití una nota de crédito o de débito.");
}

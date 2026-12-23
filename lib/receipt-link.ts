import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { fallbackProdOrigin } from "./auth/origin";

/** Enlace firmado con el que el cliente sube su comprobante. No se guarda: el mensaje lleva una marca y el enlace se arma al entregarlo a Dero Gestión. */
const MARK = /\{\{SUBIR:([a-z0-9]{10,40})\}\}/;

function signature(dueId: string): Buffer | null {
    const key = process.env.DERO_SALES_KEY ?? "";
    return /^[a-f0-9]{64}$/i.test(key) ? createHmac("sha256", Buffer.from(key, "hex")).update(`comprobante:${dueId}`).digest() : null;
}

export const receiptMark = (dueId: string) => `{{SUBIR:${dueId}}}`;
export const withReceiptPreview = (message: string) => message.replace(MARK, "[Botón «Subir comprobante»]");

/** El token va después de `#`: no llega a los registros del servidor ni a las vistas previas de WhatsApp. */
export const withReceiptLink = (message: string) => message.replace(MARK, (_, dueId: string) => {
    const mac = signature(dueId);
    if (!mac) throw new Error("Falta la clave de Dero Gestión.");
    return `Subir comprobante: ${fallbackProdOrigin()}/comprobante#${dueId}.${mac.toString("base64url")}`;
});

export function dueIdFromToken(token: string | null): string | null {
    const [, dueId, mac] = /^([a-z0-9]{10,40})\.([A-Za-z0-9_-]{43})$/.exec(token ?? "") ?? [];
    const expected = dueId ? signature(dueId) : null, given = Buffer.from(mac ?? "", "base64url");
    return expected && given.length === expected.length && timingSafeEqual(given, expected) ? dueId : null;
}

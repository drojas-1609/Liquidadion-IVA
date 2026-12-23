import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { dueIdFromToken, receiptMark, withReceiptLink, withReceiptPreview } from "@/lib/receipt-link";

const ID = "cmsintetico0001";
beforeEach(() => { vi.stubEnv("DERO_SALES_KEY", "ab".repeat(32)); vi.stubEnv("AUTH_PRODUCTION_ORIGIN", ""); });
afterEach(() => vi.unstubAllEnvs());
const link = () => withReceiptLink(`Hola\n${receiptMark(ID)}\nChau`);

it("arma el enlace al entregarlo, con el token después de #, y lo reconoce", () => {
    const text = link(), token = /comprobante#(\S+)/.exec(text)![1];
    expect(text).toMatch(/^Hola\nSubir comprobante: https:\/\/derocompanygestion\.netlify\.app\/comprobante#\S+\nChau$/);
    expect(dueIdFromToken(token)).toBe(ID);
    expect(withReceiptPreview(receiptMark(ID))).toBe("[Botón «Subir comprobante»]");
});
it("rechaza un token alterado, de otra deuda, firmado con otra clave o sin clave", () => {
    const token = /comprobante#(\S+)/.exec(link())![1];
    for (const bad of [null, "", ID, token.replace(ID, "cmsintetico0002"), `${token.slice(0, -2)}${token.at(-2) === "A" ? "B" : "A"}${token.at(-1)}`, token + "A"]) expect(dueIdFromToken(bad)).toBeNull();
    vi.stubEnv("DERO_SALES_KEY", "cd".repeat(32));
    expect(dueIdFromToken(token)).toBeNull();
    vi.stubEnv("DERO_SALES_KEY", "");
    expect(dueIdFromToken(token)).toBeNull();
    expect(link).toThrow();
});

import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/prisma", () => ({ default: {} }));
import { iibbBalance, ivaBalance } from "@/lib/client-dispatch";

const iva = (pay: string, technical: string, free: string) => ({ "IVA a pagar": pay, "IVA técnico a favor": technical, "IVA libre": free });

describe("texto del aviso al cliente", () => {
    it("IVA sin saldo a pagar informa los dos saldos a favor, sólo si existen", () => {
        expect(ivaBalance(iva("0.00", "1500.50", "20.00"), "2027-04-20", "2027-04-10")).toBe("No tenés saldo a pagar. Te quedó un saldo técnico a favor de $1.500,50 y un saldo de libre disponibilidad de $20,00.");
        expect(ivaBalance(iva("0.00", "0.00", "20.00"), null, "2027-04-10")).toBe("No tenés saldo a pagar. Te quedó un saldo de libre disponibilidad de $20,00.");
        expect(ivaBalance(iva("0.00", "0.00", "0.00"), null, "2027-04-10")).toBe("No tenés saldo a pagar.");
    });
    it("IVA a pagar lleva el vencimiento, y lo dice en pasado si ya venció", () => {
        expect(ivaBalance(iva("99.10", "0.00", "0.00"), "2027-04-20", "2027-04-20")).toBe("El saldo a pagar es de $99,10, con vencimiento el 20/04/2027.");
        expect(ivaBalance(iva("99.10", "0.00", "0.00"), "2027-04-20", "2027-04-21")).toBe("El saldo a pagar es de $99,10, que venció el 20/04/2027.");
        expect(ivaBalance(iva("99.10", "0.00", "0.00"), null, "2027-04-21")).toBe("El saldo a pagar es de $99,10.");
    });
    it("IIBB: una jurisdicción en una frase; convenio, un renglón por jurisdicción", () => {
        expect(iibbBalance({ "920 a pagar": "10.00", "920 a favor": "0.00" })).toBe("El saldo a pagar es de $10,00.");
        expect(iibbBalance({ "920 a pagar": "0.00", "920 a favor": "7.00" })).toBe("No tenés saldo a pagar. Te quedó un saldo a favor de $7,00.");
        expect(iibbBalance({ "920 a pagar": "10.00", "920 a favor": "0.00", "901 a pagar": "0.00", "901 a favor": "0.00" })).toMatch(/Santa Cruz: saldo a pagar de \$10,00\n• .+: sin saldo/);
    });
});

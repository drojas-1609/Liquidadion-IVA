import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/prisma", () => ({ default: {} }));
import { PDFDocument } from "pdf-lib";
import { bundle, iibbBalance, ivaBalance } from "@/lib/client-dispatch";
import { readZip } from "@/lib/vat-export/zip";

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

describe("archivos del aviso al cliente", () => {
    const plain = async () => { const doc = await PDFDocument.create(); doc.addPage(); return doc.save({ useObjectStreams: false }); };
    const locked = async () => new Uint8Array(Buffer.from(Buffer.from(await plain()).toString("latin1").replace(/trailer\s*<</, "trailer\n<<\n/Encrypt 1 0 R"), "latin1"));
    it("une los PDF comunes y manda aparte, sin tocarlos, los que ARCA protege", async () => {
        const book = await locked();
        await expect(PDFDocument.load(book)).rejects.toThrow(/encrypted/i);
        const { fileName, content } = await bundle("IVA-202703-comprobantes", [{ name: "a.pdf", data: await plain() }, { name: "b.pdf", data: await plain() }, { name: "IVA-202703-acuse-libro-iva.pdf", data: book }]);
        expect(fileName).toBe("IVA-202703-comprobantes.zip");
        const files = readZip(content);
        expect(files.map((f) => f.name)).toEqual(["IVA-202703-comprobantes.pdf", "IVA-202703-acuse-libro-iva.pdf"]);
        expect((await PDFDocument.load(files[0].data)).getPageCount()).toBe(2);
        expect(Buffer.from(files[1].data).equals(Buffer.from(book))).toBe(true);
    });
    it("con un solo archivo no arma un ZIP", async () => {
        const one = await locked();
        expect(await bundle("IIBB-202703-comprobantes", [{ name: "x.pdf", data: one }])).toEqual({ fileName: "IIBB-202703-comprobantes.pdf", content: Buffer.from(one) });
        expect((await bundle("IVA-202703-comprobantes", [{ name: "a.pdf", data: await plain() }, { name: "b.pdf", data: await plain() }])).fileName).toBe("IVA-202703-comprobantes.pdf");
    });
});

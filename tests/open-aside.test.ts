import { describe, expect, it } from "vitest";
import { opensAside } from "@/lib/navigation/open-aside";

describe("archivos en la app instalada del iPhone", () => {
    it("abre aparte los archivos propios y deja el resto como está", () => {
        expect(opensAside("/api/periods/p/arca-filing?receipt=BOOK", null)).toBe(true);
        for (const [address, target] of [["/api/periods/p/x", "_blank"], ["/api/drive/connect", null], ["/clients", null], ["https://otro.example/api/x", null], ["//otro.example/api/", null], [null, null]] as const) expect(opensAside(address, target)).toBe(false);
    });
});

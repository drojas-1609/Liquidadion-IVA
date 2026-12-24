import { beforeEach, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({ client: vi.fn(), read: vi.fn(), parse: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ default: { client: { findFirst: H.client } } }));
vi.mock("@/lib/drive/backup-service", () => ({ readLatestBackup: H.read }));
vi.mock("@/lib/arca-constancia/pdf-text", () => ({ pdfText: async () => "" }));
vi.mock("@/lib/arca-constancia/parse", () => ({ parseConstancia: H.parse }));
import { suggestPrint } from "@/lib/arca-billing/print-suggestion";

const scope = { organizationId: "o", clientId: "c", targetCuit: "20000000001" };
const client = (iibbRegistration: string | null, ...codes: string[]) => H.client.mockResolvedValue({ iibbRegistration, jurisdictions: codes.map((jurisdictionCode) => ({ jurisdictionCode })) });
beforeEach(() => {
    client("SIMPLIFICADO", "920");
    H.read.mockReset().mockResolvedValue(new Uint8Array(1));
    H.parse.mockReset().mockReturnValue({ cuit: "20-00000000-1", startedOn: "2025-03-01" });
});

it("completa la fecha de la constancia del Monotributo", async () => {
    expect(await suggestPrint(scope)).toMatchObject({ grossIncome: "20000000001", activityStart: "2025-03-01" });
});
it("con sólo el mes, no inventa el día", async () => {
    H.parse.mockReturnValue({ cuit: "20-00000000-1", startedOn: "2024-01" });
    expect(await suggestPrint(scope)).toMatchObject({ activityStart: "", note: expect.stringContaining("01/2024") });
});
it("sin constancia, de otro CUIT o ilegible: queda para completar a mano", async () => {
    H.read.mockResolvedValueOnce(null);
    expect((await suggestPrint(scope)).activityStart).toBe("");
    H.parse.mockReturnValueOnce({ cuit: "20-00000000-2", startedOn: "2025-03-01" });
    expect((await suggestPrint(scope)).activityStart).toBe("");
    H.read.mockRejectedValueOnce(new Error("Drive"));
    expect(await suggestPrint(scope)).toMatchObject({ grossIncome: "20000000001", activityStart: "" });
});
it("Ingresos Brutos: sólo propone lo que se puede afirmar", async () => {
    for (const [registration, codes, expected] of [["LOCAL", ["920"], "20000000001"], ["EXENTO", ["901"], "Exento"], ["LOCAL", ["902"], ""], ["CONVENIO_MULTILATERAL", ["920"], ""], [null, [], ""]] as const) {
        client(registration, ...codes);
        expect((await suggestPrint(scope)).grossIncome, String(registration)).toBe(expected);
    }
});

import { expect, it, vi } from "vitest";
import { progressLabel, progressOf, waitReadOnly } from "../lib/arca-sync/progress";

const timeout = Object.assign(new Error(), { name: "TimeoutError" });
it("recupera la lectura con intervalos crecientes", async () => {
    const wait = vi.fn().mockRejectedValueOnce(timeout).mockResolvedValue(undefined);
    const report = vi.fn();
    await waitReadOnly(wait, 10000, Infinity, report);
    expect(wait.mock.calls).toEqual([[1000], [2000]]);
    expect(report.mock.calls).toEqual([[1]]);
});
it("respeta vencimiento y errores definitivos", async () => {
    const wait = vi.fn().mockRejectedValue(new Error("session"));
    await expect(waitReadOnly(wait, 100, 1, vi.fn())).rejects.toMatchObject({ name: "TimeoutError" });
    expect(wait).not.toHaveBeenCalled();
    await expect(waitReadOnly(wait, 100, Infinity, vi.fn())).rejects.toThrow("session");
    expect(wait).toHaveBeenCalledTimes(1);
});
it("sólo comunica códigos conocidos y reintentos válidos", () => {
    expect(progressOf({stage:"BOOK",retry:1,extra:"dato"})).toEqual({stage:"BOOK",retry:1});
    expect(progressLabel([{stage:"BOOK",retry:1}])).toContain("1 de 3");
    expect(progressLabel([{stage:"toString",retry:0}])).toBe("");
    expect(progressOf({stage:"LOGIN",retry:4})).toBeNull();
});

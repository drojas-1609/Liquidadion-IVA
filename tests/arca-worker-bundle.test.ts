import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";

// Netlify responde 202 aunque la función falle al cargar: la corrida queda «Iniciando» sin ningún aviso.
it("el paquete del robot de ARCA carga sin Prisma ni módulos server-only", { timeout: 30_000 }, async () => {
    const cache = path.resolve("node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const dir = mkdtempSync(path.join(cache, "arca-worker-"));
    try {
        const outfile = path.join(dir, "worker.mjs");
        const { metafile } = await build({
            entryPoints: ["netlify/functions/arca-download-background.mts"], outfile, metafile: true,
            bundle: true, platform: "node", format: "esm", external: ["@sparticuz/chromium", "playwright-core"], logLevel: "error",
        });
        expect(Object.keys(metafile.inputs).filter((file) => /server-only|@prisma/.test(file))).toEqual([]);
        const worker = await import(/* @vite-ignore */ pathToFileURL(outfile).href);
        expect(worker.config).toMatchObject({ background: true, path: "/_arca-sync/worker" });
        expect((await worker.default(new Request("http://localhost/", { method: "POST" }))).status).toBe(401);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

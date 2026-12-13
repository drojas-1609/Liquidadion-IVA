import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * xlsx (SheetJS) dejó de publicar en el registro npm en 0.18.5, que tiene
 * vulnerabilidades conocidas (prototype pollution y ReDoS). Las versiones
 * corregidas sólo se distribuyen por el CDN oficial, así que la dependencia
 * apunta a un tarball versionado y el lockfile fija su hash sha512: si el
 * archivo del CDN cambiara, `npm ci` falla en lugar de instalar otra cosa.
 */
const URL = "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz";
/** Digest del tarball 0.20.3, calculado por npm al descargarlo del CDN (el mismo que publica el registro de integridad del lockfile). */
const INTEGRITY = "sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==";
const read = (f: string) => JSON.parse(readFileSync(join(process.cwd(), f), "utf8"));

describe("dependencia xlsx fijada", () => {
    it("package.json apunta al tarball versionado del CDN oficial (no a un rango ni a una URL sin versión)", () => {
        expect(read("package.json").dependencies.xlsx).toBe(URL);
    });

    it("el lockfile resuelve esa misma URL y fija su integridad sha512", () => {
        const entry = read("package-lock.json").packages["node_modules/xlsx"];
        expect(entry.version).toBe("0.20.3");
        expect(entry.resolved).toBe(URL);
        expect(entry.integrity).toBe(INTEGRITY);
    });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(new URL("../../prisma/migrations/20261226185902_fixed_asset_invoices/migration.sql", import.meta.url), "utf8").replace(/--.*$/gm, "");

describe("migración 20261226185902_fixed_asset_invoices", () => {
    it("sólo agrega: dos columnas opcionales y la tabla de facturas, sin acceso por la Data API", () => {
        expect(sql).not.toMatch(/\b(DROP|TRUNCATE|RENAME|GRANT|INSERT|NOT VALID)\b|\bDELETE FROM\b|\bUPDATE "/i);
        expect(sql).toMatch(/ADD COLUMN\s+"carCap" BOOLEAN,/);
        expect(sql).toMatch(/ADD COLUMN\s+"disposalPrice" DECIMAL\(15,2\);/);
        expect(sql).toContain('ALTER TABLE "FixedAssetInvoice" ENABLE ROW LEVEL SECURITY');
    });
    it("una factura asociada no se borra sola; al eliminar el bien se sueltan sus facturas", () => {
        expect(sql).toMatch(/REFERENCES "Invoice"\("id", "organizationId"\) ON DELETE RESTRICT/);
        expect(sql).toMatch(/REFERENCES "FixedAsset"\("id"\) ON DELETE CASCADE/);
    });
});

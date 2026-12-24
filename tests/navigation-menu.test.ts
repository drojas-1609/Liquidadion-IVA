import { describe, it, expect } from "vitest";
import { activeItem, buildClientMenu, parseRoute, periodHref } from "@/lib/navigation/menu";

describe("menú lateral por módulos", () => {
  it("lee cliente, período y pantalla desde la ruta", () => {
    expect(parseRoute("/client/c1/period/p1/liquidation")).toEqual({ clientId: "c1", periodId: "p1", periodPage: "liquidation" });
    expect(parseRoute("/client/c1/period/p1")).toEqual({ clientId: "c1", periodId: "p1", periodPage: null });
    expect(parseRoute("/client/c1/period/new")).toEqual({ clientId: "c1", periodId: null, periodPage: null });
    expect(parseRoute("/client/c1/journal")).toEqual({ clientId: "c1", periodId: null, periodPage: null });
    expect(parseRoute("/clients")).toEqual({ clientId: null, periodId: null, periodPage: null });
  });

  it("el selector de período conserva la pantalla sólo si es de período", () => {
    expect(periodHref("c1", "p2", "sales")).toBe("/client/c1/period/p2/sales");
    expect(periodHref("c1", "p2", "purchases")).toBe("/client/c1/period/p2/purchases");
    expect(periodHref("c1", "p2", null)).toBe("/client/c1/period/p2");
    expect(periodHref("c1", "p2", "otra")).toBe("/client/c1/period/p2");
  });

  const menu = (over: Partial<Parameters<typeof buildClientMenu>[0]> = {}) => buildClientMenu({ clientId: "c1", periodId: "p1", hasIva: true, ...over });

  it("arma los módulos en orden; sin IVA quedan los que no lo necesitan", () => {
    expect(menu().map((g) => g.label)).toEqual(["Cliente", "Impuestos", "Comprobantes", "Bancos, cobros y pagos", "Contabilidad", "Sueldos"]);
    expect(menu({ hasIva: false }).map((g) => g.key)).toEqual(["cliente", "bancos", "contabilidad", "sueldos"]);
    expect(menu({ hasIva: false }).find((g) => g.key === "bancos")!.items.map((i) => i.label)).toEqual(["Extractos bancarios", "Conciliación bancaria"]);
  });

  it("no repite nombres ni direcciones entre módulos", () => {
    const items = menu().flatMap((g) => g.items);
    expect(new Set(items.map((i) => i.label)).size).toBe(items.length);
    expect(new Set(items.map((i) => i.href)).size).toBe(items.length);
  });

  it("sin períodos ofrece crearlo y no enlaza pantallas de un período", () => {
    const taxes = menu({ periodId: null }).find((g) => g.key === "impuestos")!.items;
    expect(taxes[0]).toEqual({ label: "Crear el primer período", href: "/client/c1/period/new" });
    expect(taxes.slice(1).map((i) => i.href)).toEqual(["/client/c1/iibb", "/client/c1/iibb/cm-ventas", "/client/c1/ganancias", "/client/c1/pago-impuestos"]);
  });

  it("Impuestos separa los datos del mes, IVA e Ingresos Brutos", () => {
    const items = menu().find((x) => x.key === "impuestos")!.items;
    const of = (sec: string) => items.filter((i) => i.section === sec).map((i) => i.label);
    expect(of("Datos del mes")).toEqual(["Importar Libro IVA Digital", "Ventas del mes", "Compras del mes", "Retenciones y percepciones"]);
    expect(of("IVA")).toEqual(["Liquidación de IVA", "Presentación en ARCA"]);
    expect(of("Ingresos Brutos")).toEqual(["Ventas por actividad", "Liquidación de IIBB", "Alícuotas e ingresos anuales", "Ventas por jurisdicción (CM)"]);
  });

  it("marca el ítem más específico y distingue ventas de compras por el parámetro", () => {
    const at = (path: string, search = "") => activeItem(path, search, menu())?.item.label ?? null;
    expect(at("/client/c1/period/p1/sales/new")).toBe("Ventas del mes");
    expect(at("/client/c1/period/p1")).toBe("Resumen del período");
    expect(at("/client/c1/journal")).toBe("Libro diario");
    expect(at("/client/c1/iibb/cm-ventas")).toBe("Ventas por jurisdicción (CM)");
    expect(at("/client/c1/comprobantes", "libro=compras&q=x")).toBe("Compras");
    expect(at("/client/c1/contrapartes/ficha", "tipo=proveedores")).toBe("Fichas de proveedores");
    expect(at("/client/c1/journalx")).toBeNull();
    expect(at("/settings")).toBeNull();
  });
});

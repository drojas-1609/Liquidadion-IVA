import { describe, it, expect } from "vitest";
import { activeHref, buildClientMenu, parseRoute, periodHref } from "@/lib/navigation/menu";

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

  it("arma Impuestos, Contabilidad, Sueldos y Respaldos; sin IVA no hay Impuestos", () => {
    const withIva = buildClientMenu({ clientId: "c1", periodId: "p1", hasIva: true }).map((g) => g.key);
    expect(withIva).toEqual(["resumen", "impuestos", "contabilidad", "sueldos", "respaldos", "cliente"]);
    const noIva = buildClientMenu({ clientId: "c1", periodId: "p1", hasIva: false }).map((g) => g.key);
    expect(noIva).not.toContain("impuestos");
  });

  it("sin períodos ofrece crearlo; los estados contables se anuncian sin enlace", () => {
    const g = buildClientMenu({ clientId: "c1", periodId: null, hasIva: true });
    expect(g.find((x) => x.key === "impuestos")!.items).toEqual([
      { label: "Crear el primer período", href: "/client/c1/period/new" },
      { section: "Comprobantes", label: "Comprobantes de ventas", href: "/client/c1/comprobantes?libro=ventas" },
      { section: "Comprobantes", label: "Comprobantes de compras", href: "/client/c1/comprobantes?libro=compras" },
      { section: "Comprobantes", label: "Proveedores", href: "/client/c1/contrapartes?tipo=proveedores" },
      { section: "Comprobantes", label: "Clientes", href: "/client/c1/contrapartes?tipo=clientes" },
      { section: "Comprobantes", label: "Emisión electrónica", href: "/client/c1/emision" },
      { section: "Ingresos Brutos", label: "Alícuotas e ingresos anuales", href: "/client/c1/iibb" },
      { section: "Ingresos Brutos", label: "Ventas por jurisdicción (CM)", href: "/client/c1/iibb/cm-ventas" },
    ]);
    const ec = g.find((x) => x.key === "contabilidad")!.items.find((i) => i.label === "Estados contables")!;
    expect(ec.href).toBe("/client/c1/eecc");
    expect(ec.hint).toContain("Estado de situación patrimonial");
  });

  it("Impuestos separa IVA e Ingresos Brutos en secciones", () => {
    const items = buildClientMenu({ clientId: "c1", periodId: "p1", hasIva: true }).find((x) => x.key === "impuestos")!.items;
    const of = (sec: string) => items.filter((i) => i.section === sec).map((i) => i.label);
    expect(of("IVA")).toEqual(["Libro IVA ventas", "Libro IVA compras", "Liquidación de IVA", "Presentación ARCA", "Importar Libro IVA Digital"]);
    expect(of("Ingresos Brutos")).toEqual(["Liquidación de IIBB", "Ventas por actividad", "Alícuotas e ingresos anuales", "Ventas por jurisdicción (CM)"]);
    expect(items.find((i) => i.label === "Liquidación de IIBB")!.href).toBe("/client/c1/period/p1/iibb-liquidation");
  });

  it("marca el ítem más específico", () => {
    const g = buildClientMenu({ clientId: "c1", periodId: "p1", hasIva: true });
    expect(activeHref("/client/c1/period/p1/sales/new", g)).toBe("/client/c1/period/p1/sales");
    expect(activeHref("/client/c1/period/p1", g)).toBe("/client/c1/period/p1");
    expect(activeHref("/client/c1/journal", g)).toBe("/client/c1/journal");
    expect(activeHref("/client/c1/iibb/cm-ventas", g)).toBe("/client/c1/iibb/cm-ventas");
    expect(activeHref("/settings", g)).toBeNull();
  });
});

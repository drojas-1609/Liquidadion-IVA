import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import { serializeInvoice, serializeTaxRecord, serializeClient, serializeLiquidation } from "@/lib/serializers";
import { computeLiquidation, type PeriodForCalc } from "@/lib/liquidation-calc";

const repo = fileURLToPath(new URL("../", import.meta.url));

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (e === "route.ts") out.push(p);
  }
  return out;
}

/**
 * Inventario definitivo de rutas API y su tratamiento de decimales.
 * `models`: modelos con Decimal que la ruta puede devolver.
 * `serializer`: serializador explícito esperado, o null si la ruta no expone
 * decimales (se justifica en el comentario).
 */
const EXPECTED = {
  "app/api/clients/route.ts": { models: ["Client"], serializer: "serializeClient" },
  // PATCH devuelve el Client actualizado serializado; DELETE responde 204 sin cuerpo.
  "app/api/clients/[id]/route.ts": { models: ["Client"], serializer: "serializeClient" },
  "app/api/internal/dero/route.ts": { models: [], serializer: null },
  "app/api/invoices/route.ts": { models: ["Invoice"], serializer: "serializeInvoice" },
  // PATCH devuelve el Invoice corregido serializado; DELETE responde 204 sin cuerpo.
  "app/api/invoices/[id]/route.ts": { models: ["Invoice"], serializer: "serializeInvoice" },
  "app/api/invoices/[id]/detail/route.ts": { models: ["Invoice"], serializer: "serializeInvoice" },
  // Ficha de proveedor o cliente: devuelve token y conteos (sin decimales).
  // Reglas de sugerencia de cuentas: devuelve sólo el id (sin decimales).
  "app/api/clients/[id]/account-rules/route.ts": { models: [], serializer: null },
  // Pagos y conciliación: la vista previa devuelve importes ya formateados con toFixed(2); confirmar, imputar y generar el asiento devuelven ids y conteos.
  "app/api/clients/[id]/bank-statements/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/bank-movements/[movementId]/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/bank-entries/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/counterparties/route.ts": { models: [], serializer: null },
  // Sugerencia de cuentas con IA: devuelve códigos y nombres de cuentas (sin decimales).
  "app/api/clients/[id]/counterparties/suggest-account/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/counterparties/arca-sync/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/fiscal-years/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/bank-movements/bulk/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/card-statements/[statementId]/fx/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/conciliacion-report/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/accounts/export/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/accounts/import/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/journal/export/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/fiscal-years/[fyId]/opening/route.ts": { models: [], serializer: null },
  // EECC (E1): GET devuelve importes de capital, aportes y préstamos ya en texto (toString en loadEeccData);
  // altas, cambios y bajas devuelven id, ok o los valores validados (strings), sin Decimal.
  "app/api/clients/[id]/eecc/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/eecc/[kind]/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/eecc/[kind]/[recordId]/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/eecc/chart-attributes/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/fiscal-years/[fyId]/eecc/route.ts": { models: [], serializer: null },
  // Ajuste por inflación: el papel de trabajo sale con importes y coeficientes ya en texto (serializeAxi, toFixed); GET ?format=xlsx devuelve el Excel.
  "app/api/clients/[id]/fiscal-years/[fyId]/axi/route.ts": { models: [], serializer: null },
  // Bienes de uso: el papel (serializeFixedAssets) y el registro (assetView) salen con importes en texto (toFixed); GET ?format=xlsx devuelve el Excel.
  "app/api/clients/[id]/fiscal-years/[fyId]/fixed-assets/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/fiscal-years/[fyId]/adjustments/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/fiscal-years/[fyId]/inventory/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/fiscal-years/[fyId]/investments/route.ts": { models: [], serializer: null },
  // Estados básicos: el papel (serializeStatements) sale con importes en texto (toFixed); los renglones del comparativo se guardan como texto. GET ?format=xlsx devuelve el Excel.
  "app/api/clients/[id]/fiscal-years/[fyId]/statements/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/journal/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/fiscal-years/[fyId]/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/fixed-assets/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/fixed-assets/invoices/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/fixed-assets/[assetId]/route.ts": { models: [], serializer: null },
  // Contadores que firman: nombre, título, matrícula, CUIT y estado (sin Decimal).
  "app/api/organization/auditors/route.ts": { models: [], serializer: null },
  "app/api/organization/auditors/[auditorId]/route.ts": { models: [], serializer: null },
  // Índices FACPCE: los valores salen como texto con Decimal.toString() en loadIndexOverview (sin redondeo); el resto son conteos y meses.
  "app/api/facpce-index/route.ts": { models: [], serializer: null },
  // Tarea diaria de índices FACPCE: devuelve estado, conteos y el último mes (sin decimales).
  "app/api/internal/facpce-index/route.ts": { models: [], serializer: null },
  // Pendientes de importación: check devuelve importes ya en texto (toFixed); confirm/discard, id y resolución.
  "app/api/import-pending/[id]/route.ts": { models: [], serializer: null },
  // Cambio de período IVA de una compra: devuelve sólo id, periodId y updatedAt (sin decimales).
  "app/api/invoices/[id]/period/route.ts": { models: [], serializer: null },
  "app/api/taxes/route.ts": { models: ["TaxRecord"], serializer: "serializeTaxRecord" },
  // PATCH devuelve el TaxRecord corregido serializado; DELETE responde 204 sin cuerpo.
  "app/api/taxes/[id]/route.ts": { models: ["TaxRecord"], serializer: "serializeTaxRecord" },
  // Period no tiene campos Decimal, pero igual se serializa (serializePeriod)
  // para NO exponer organizationId/createdById/updatedById.
  "app/api/periods/route.ts": { models: [], serializer: "serializePeriod" },
  // DELETE de un período vacío: 204 sin cuerpo (no expone modelos).
  "app/api/periods/[id]/route.ts": { models: [], serializer: null },
  // PATCH de la inclusión TurIVA: responde { periodId, turivaIncluded } (sin Decimal).
  "app/api/periods/[id]/vat-settings/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/credit-proration/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/vat-position/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/iibb-position/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/iibb-export/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/tribute-sync/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/accounts/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/accounts/[accountId]/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/accounts/[accountId]/subaccounts/route.ts": { models: [], serializer: null },
  "app/api/arca-constancia/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/iibb-activities/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/gross-income/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/income-tax/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/iibb-annual-review/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/cm-points/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/cm-sales/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/iibb-activities/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/iibb-cost-adjustments/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/iibb-cost-splits/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/accounts/apply-model/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/journal/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/journal/tax-payment/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/journal/[entryId]/route.ts": { models: [], serializer: null },
  "app/api/drive/route.ts": { models: [], serializer: null },
  "app/api/drive/connect/route.ts": { models: [], serializer: null },
  "app/api/drive/callback/route.ts": { models: [], serializer: null },
  "app/api/internal/drive-backup/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/backups/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/backups/retry/route.ts": { models: [], serializer: null },
  // Sueldos: responden importes como texto (toFixed) o identificadores.
  "app/api/periods/[id]/payroll-f931/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/payroll-zone/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/vat-reduction/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/union-slips/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/union-slips/[slipId]/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/accounting-profile/route.ts": { models: [], serializer: null },
  // Clasificación por lote: responde sólo el conteo. Paquete: binario ZIP (sin JSON con importes).
  "app/api/periods/[id]/invoice-classification/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/invoice-note/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/invoice-perceptions/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/other-taxes-rule/route.ts": { models: [], serializer: null },
  "app/api/internal/arca-sync/route.ts": { models: [], serializer: null },
  // Carga del Libro IVA en ARCA: estado de la corrida; el cotejo ya guarda los importes como texto. La captura es JPEG.
  "app/api/internal/arca-filing/route.ts": { models: [], serializer: null },
  "app/api/internal/dero/envios/route.ts": { models: [], serializer: null },
  // Ingreso directo a ARCA: responde una página HTML, sin datos de la base.
  "app/api/clients/[id]/arca-login/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/client-dispatch/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/tax-due/route.ts": { models: [], serializer: null },
  "app/api/comprobante/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/billing-issuer/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/billing-logo/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/billing-products/route.ts": { models: [], serializer: null },
  // Los importes de la revisión y de la lista ya son texto; la descarga es un PDF.
  "app/api/clients/[id]/billing-vouchers/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/billing-vouchers/[voucherId]/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/billing-vouchers/[voucherId]/email/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/mailbox/route.ts": { models: [], serializer: null },
  "app/api/clients/[id]/portal/route.ts": { models: [], serializer: null },
  // Acceso del cliente: los mismos textos que la emisión del estudio, sin actividades.
  "app/api/facturacion/comprobantes/route.ts": { models: [], serializer: null },
  "app/api/facturacion/comprobantes/[voucherId]/route.ts": { models: [], serializer: null },
  "app/api/facturacion/logo/route.ts": { models: [], serializer: null },
  "app/api/facturacion/cuit/route.ts": { models: [], serializer: null },
  "app/api/vincular-gmail/route.ts": { models: [], serializer: null },
  "app/api/vincular-gmail/callback/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/arca-filing/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/arca-sync/route.ts": { models: [], serializer: null },
  // Confirmar o descartar la vista previa: responde el estado de las fuentes; los importes del resumen ya son texto.
  "app/api/periods/[id]/arca-sync/decision/route.ts": { models: [], serializer: null },
  // Filas pendientes recalculadas con el importador: importes como texto, sin modelos de Prisma.
  "app/api/periods/[id]/arca-sync/pending/route.ts": { models: [], serializer: null },
  // Datos iniciales de IVA Simple: devuelve el estado de la sincronización (booleanos y enums).
  "app/api/periods/[id]/arca-sync/initial-data/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/purchase-account/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/vat-package/route.ts": { models: [], serializer: null },
  // Vista previa / confirmación de percepciones: importes como string con toFixed(2) en la ruta.
  "app/api/periods/[id]/tax-import/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/carry-perception/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/iibb-import/route.ts": { models: [], serializer: null },
  // Cierre / reapertura: responden { periodId, status, updatedAt } (sin Decimal ni la fila cruda).
  "app/api/periods/[id]/close/route.ts": { models: [], serializer: null },
  // Lectura del PDF de la DDJJ presentada: lee Period (sin Decimal) y responde
  // saldos como strings decimales; no expone modelos.
  "app/api/periods/[id]/filing-pdf/route.ts": { models: [], serializer: null },
  "app/api/periods/[id]/reopen/route.ts": { models: [], serializer: null },
  // Importación del Libro IVA Digital: la vista previa expone importes como
  // strings (serializePreview); la confirmación responde sólo conteos.
  "app/api/periods/[id]/libro-iva-import/preview/route.ts": { models: ["Invoice"], serializer: "serializePreview" },
  "app/api/periods/[id]/libro-iva-import/confirm/route.ts": { models: [], serializer: null },
  // Resultado de cada confirmación (operationId) según el AuditLog: estados y
  // conteos, sin importes ni Decimal.
  "app/api/periods/[id]/libro-iva-import/route.ts": { models: [], serializer: null },
  // Consulta de CUIT en ARCA: responde la propuesta normalizada (strings), sin
  // modelos de la base ni Decimal; no lee ni escribe Client.
  "app/api/arca/cuit-lookup/route.ts": { models: [], serializer: null },
  // Auditoría de consultas ARCA: fecha ISO, perfil y código de resultado; AuditLog no tiene Decimal.
  "app/api/arca/lookup-audit/route.ts": { models: [], serializer: null },
  // Catálogos y reglas son archivos públicos versionados (sin Prisma ni Decimal);
  // las tasas viajan como strings decimales.
  "app/api/activity-catalogs/route.ts": { models: [], serializer: null },
  "app/api/activity-catalogs/search/route.ts": { models: [], serializer: null },
  "app/api/iibb-rates/suggest/route.ts": { models: [], serializer: null },
  // Devuelve XLSX binario (no JSON); internamente serializeLiquidation -> strings.
  // Usuarios del estudio: sin decimales; sólo ids, estados y resultados de envío.
  "app/api/organization/invitations/route.ts": { models: [], serializer: null },
  "app/api/organization/invitations/[id]/resend/route.ts": { models: [], serializer: null },
  "app/api/organization/invitations/[id]/revoke/route.ts": { models: [], serializer: null },
  "app/api/organization/members/[id]/route.ts": { models: [], serializer: null },
  "app/api/organization/members/[id]/disable/route.ts": { models: [], serializer: null },
  "app/api/organization/members/[id]/enable/route.ts": { models: [], serializer: null },
  "app/api/client/[id]/period/[periodId]/export/route.ts": { models: ["Invoice", "TaxRecord", "Client"], serializer: "serializeLiquidation" },
} as const;

describe("auditoría de serialización de decimales (punto 2)", () => {
  it("el inventario cubre TODAS las rutas bajo app/api/**", () => {
    const found = walk(join(repo, "app/api"))
      .map((p) => p.slice(repo.length))
      .sort();
    expect(found).toEqual(Object.keys(EXPECTED).sort());
  });

  it("Period NO tiene campos Decimal (por eso /api/periods no serializa)", () => {
    const schema = readFileSync(join(repo, "prisma/schema.prisma"), "utf8");
    const periodBlock = schema.slice(schema.indexOf("model Period {"), schema.indexOf("}", schema.indexOf("model Period {")));
    expect(periodBlock).not.toMatch(/Decimal/);
  });

  it("cada ruta que puede devolver un modelo con Decimal usa serialización explícita", () => {
    for (const [rel, cfg] of Object.entries(EXPECTED)) {
      const src = readFileSync(join(repo, rel), "utf8");
      if (cfg.serializer) {
        expect(src, `${rel} debe importar ${cfg.serializer}`).toContain(cfg.serializer);
      }
      // ninguna ruta debe hacer NextResponse.json(<entidad prisma cruda>)
      expect(src, `${rel} no debe responder prisma.* crudo`).not.toMatch(
        /NextResponse\.json\(\s*(newInvoice|newClient|newTaxRecord|period|invoice|client)\s*\)/,
      );
      // no se depende de Decimal.toJSON() implícito
      expect(src).not.toMatch(/toJSON/);
    }
  });

  it("respuesta anidada (liquidación: period -> invoices/taxRecords/client): todo string", () => {
    const D = (v: string) => new Prisma.Decimal(v);
    const period: PeriodForCalc = {
      client: { defaultIibbRate: D("3.5") },
      invoices: [
        { category: "SALES", netAmount: D("100.00"), vatAmount: D("21.00"), totalAmount: D("121.00") },
        { category: "PURCHASES", netAmount: D("50.00"), vatAmount: D("10.50"), totalAmount: D("60.50") },
      ],
      taxRecords: [{ type: "RETENCION IVA", amount: D("5.00") }],
    };
    const dto = serializeLiquidation(computeLiquidation(period));

    const allStrings = (o: unknown): boolean =>
      typeof o === "object" && o !== null
        ? Object.values(o).every((v) => (typeof v === "object" ? allStrings(v) : typeof v === "string"))
        : typeof o === "string";

    expect(allStrings(dto)).toBe(true);
    expect(dto.sales.net).toBe("100.00");
    expect(dto.iibb.rate).toBe("3.5");
    // round-trip JSON estable
    expect(JSON.parse(JSON.stringify(dto)).iva.debit).toBe("21.00");
  });

  it("serializeInvoice / serializeTaxRecord / serializeClient: cero Decimal en el JSON", () => {
    const D = (v: string) => new Prisma.Decimal(v);
    const inv = serializeInvoice({
      id: "i", date: new Date(0), type: "FC A", pointOfSale: 1, number: 1,
      entityName: "e", entityCuit: "c", netAmount: D("1"), vatRate: D("21"),
      vatAmount: D("0.21"), totalAmount: D("1.21"), category: "SALES", periodId: "p",
    });
    const tax = serializeTaxRecord({ id: "t", date: new Date(0), type: "X", amount: D("2"), description: null, periodId: "p", updatedAt: new Date(0) });
    const cli = serializeClient({
      id: "c", name: "n", cuit: "q", condition: "RI", address: null,
      defaultIibbRate: D("3"), createdAt: new Date(0), updatedAt: new Date(0),
    });
    for (const o of [inv, tax, cli]) {
      for (const v of Object.values(o)) {
        expect(v instanceof Prisma.Decimal).toBe(false);
      }
    }
  });
});

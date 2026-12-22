import "server-only";
import { Prisma } from "@prisma/client";
import { D, sum, sub, roundMoney } from "./decimal";
import { CODES_T } from "./arca/voucher-matrix";
import { iibbByActivity, type IibbActivityConfig, type IibbActivityLine, type IibbSaleSlice, type IibbActivityResult } from "./iibb/activity-base";
import {
  normalizeInvoiceRow,
  globalCoefficientOf,
  computeProratedCredit,
  MissingGlobalProrationCoefficientError,
  type InvoiceRowLike,
  type PeriodVatSettingsLike,
} from "./invoice-model";

/**
 * Cálculo autoritativo de la liquidación de un período.
 *
 * ÚNICA fuente de esta lógica: la consumen la exportación a Excel, el
 * dashboard de período y la pantalla de liquidación. Sin aritmética nativa
 * de JS en ningún paso. Sin redondeos intermedios: solo se redondea el
 * impuesto de IIBB, que es un importe calculado por la app.
 *
 * `vatRate` y `defaultIibbRate` son número de porcentaje (21, 10.5), no
 * coeficiente.
 *
 * Fase A: cada comprobante se lee con `normalizeInvoiceRow` (lib/invoice-model):
 *  - Débito fiscal   = Σ_ventas  signo × IVA liquidado (totalVatAmount)
 *  - Crédito directo = Σ_compras signo × directComputableVatCreditAmount
 *                      (líneas DIRECT_COMPUTABLE; DIRECT_NON_COMPUTABLE aporta 0)
 *  - Prorrateo       = HALF_UP(coeficiente global × Σ IVA de las líneas
 *                      GLOBAL_PRORATION de facturas y notas de débito, 2) — UNA
 *                      vez, sobre el total del PERÍODO — − IVA COMPLETO de las
 *                      notas de crédito con líneas GLOBAL_PRORATION (la operación
 *                      se canceló: se restituye todo el crédito, como el Portal
 *                      IVA, «Crédito Fiscal Computable a Restituir Global»;
 *                      criterio del estudio 28/11/2026). Sin coeficiente -> falla cerrada.
 *  - Crédito por compras = crédito directo + prorrateo
 *  - Ajustes al crédito fiscal por contribuciones a la Seguridad Social
 *    (importe COMPUTABLE que carga el estudio; la app no calcula porcentajes):
 *      · Ley 27.467 art. 91: antes que los demás créditos y hasta el débito
 *        fiscal del período (el excedente no se computa: no genera saldo a favor).
 *      · Ley 27.541 art. 21 y Anexo I: se suma al crédito, sin tope.
 *  - Crédito fiscal por TurIVA (período «Incluido en el Régimen TurIVA»):
 *    Σ_ventas signo × IVA de los comprobantes clase «T» (195/196/197). El IVA
 *    facturado y no cobrado al turista se declara como «TurIVA» (RG conjunta
 *    3971 AFIP y 566/2016 MT, art. 14) y el Portal IVA lo suma al crédito
 *    («Operaciones que generan Crédito Fiscal por TurIVA»), sin prorrateo.
 *  - Total del crédito fiscal = compras + art. 91 aplicado + Anexo I + TurIVA
 *  - Saldo técnico (F.2051, Determinación del impuesto) =
 *      débito − crédito − saldo técnico a favor del período anterior.
 *    Positivo: a favor de ARCA. Negativo: a favor del contribuyente; se
 *    traslada y NO se compensa con retenciones ni percepciones.
 *  - Saldo de libre disponibilidad del período anterior (neto de usos, lo
 *    carga el estudio), retenciones, percepciones y percepciones aduaneras
 *    sólo cancelan el saldo técnico a favor de ARCA; el excedente es saldo a
 *    favor de libre disponibilidad. Retención o percepción sale del tipo
 *    (catálogo cerrado lib/tax-types) y la aduanera de `nature`.
 *  - Base IIBB       = Σ_ventas  signo × grossIncomeTaxBaseAmount
 *    (gravado + sin discriminar + no gravado + exento: iibbSalesBase)
 *  - IIBB (estructura DDJJ F.5680): impuesto − saldo anterior − retenciones
 *    (incl. SIRTAC) − percepciones − aduaneras − bancarias (SIRCREB) − pagos a
 *    cuenta − otros créditos + otros débitos. Cliente local: sólo deducciones de
 *    su jurisdicción (o sin jurisdicción).
 *  El signo sale exclusivamente del código oficial del comprobante. Las filas
 *  heredadas sin representar se liquidan EXACTAMENTE como antes. Las
 *  percepciones informadas en el comprobante NO entran (fase F); las de
 *  TaxRecord siguen entrando como hasta ahora.
 */

/** Fila de Invoice para el cálculo (columnas nuevas opcionales). */
export type InvoiceForCalc = InvoiceRowLike;

export interface TaxRecordForCalc {
  type: string;
  amount: Prisma.Decimal;
  /** Detalle F.2051: CUSTOMS_PERCEPTION separa la percepción aduanera. */
  nature?: string | null;
  /** IIBB: jurisdicción de la deducción (código de la Comisión Arbitral); null = sin informar. */
  jurisdictionCode?: string | null;
}

/** Datos de la DDJJ de IIBB que carga el estudio (PeriodIibbPosition). */
export interface IibbPositionForCalc {
  previousBalance: Prisma.Decimal;
  paymentsOnAccount: Prisma.Decimal;
  otherCredits: Prisma.Decimal;
  otherDebits: Prisma.Decimal;
}

export type VatCreditAdjustmentRegimeLike = "LEY_27541_ANEXO_I" | "LEY_27467_ART_91";

export interface VatCreditAdjustmentForCalc {
  regime: VatCreditAdjustmentRegimeLike | string;
  computableAmount: Prisma.Decimal;
}

export interface PeriodForCalc {
  invoices: InvoiceForCalc[];
  taxRecords: TaxRecordForCalc[];
  /**
   * `iibbJurisdiction`: jurisdicción de la DDJJ local (cliente inscripto en una
   * sola jurisdicción). Con ella, las deducciones de OTRA jurisdicción no se
   * computan (quedan en `excludedOtherJurisdictions`); las sin jurisdicción sí.
   */
  client: { fiscalOnly?: boolean; defaultIibbRate: Prisma.Decimal | null; iibbJurisdiction?: string | null };
  /** Posición de IIBB del período; ausente = sin saldo anterior ni otros conceptos. */
  iibbPosition?: IibbPositionForCalc | null;
  /** Configuración de IVA del período; ausente = NONE, sin coeficiente, sin saldo anterior. */
  vatSettings?: (PeriodVatSettingsLike & { previousTechnicalBalance?: Prisma.Decimal | null; previousFreeBalance?: Prisma.Decimal | null }) | null;
  /** Porcentaje de reducción del saldo técnico (lib/vat-reduction.ts); ausente = 0. */
  vatReductionPercent?: number;
  /** Ajustes al crédito fiscal por contribuciones a la Seguridad Social; ausente = ninguno. */
  vatCreditAdjustments?: VatCreditAdjustmentForCalc[] | null;
  /**
   * IIBB por actividad (cliente LOCAL de una jurisdicción): configuración de la
   * ficha y ventas agrupadas por punto de venta y corrección manual. Ausente =
   * cálculo con la alícuota única de la ficha (Convenio Multilateral, sin
   * jurisdicción o sin actividades).
   */
  iibbActivities?: { config: IibbActivityConfig; slices: IibbSaleSlice[] } | null;
}

export interface LiquidationTotals {
  net: Prisma.Decimal;
  vat: Prisma.Decimal;
  total: Prisma.Decimal;
}

export interface LiquidationResult {
  sales: LiquidationTotals;
  purchases: LiquidationTotals;
  iva: {
    debit: Prisma.Decimal;
    /** Total del crédito fiscal del período = creditPurchases + ajustes aplicados + TurIVA. */
    credit: Prisma.Decimal;
    /** Crédito por compras = creditDirect + creditProrated. */
    creditPurchases: Prisma.Decimal;
    creditDirect: Prisma.Decimal;
    creditProrated: Prisma.Decimal;
    /** IVA sujeto a prorrateo global (con signo). */
    globalProrationVat: Prisma.Decimal;
    /** Parte de las notas de crédito (≤ 0): se restituye completa, sin coeficiente. */
    globalProrationVatCreditNotes: Prisma.Decimal;
    /**
     * Restituciones por notas de crédito (≥ 0): las emitidas restan del débito y
     * las recibidas del crédito. ARCA las suma al lado contrario (restitución de
     * crédito en el débito y de débito en el crédito), así que sus totales son
     * débito + esto y crédito + esto; el saldo es el mismo.
     */
    creditNoteRestitutions: Prisma.Decimal;
    /** Crédito fiscal por TurIVA (IVA de los comprobantes clase «T»; 0 sin TurIVA). */
    creditTurIva: Prisma.Decimal;
    /** Ley 27.541 Anexo I: computable cargado (sin tope). */
    creditSocialSecurityAnnexI: Prisma.Decimal;
    /** Ley 27.467 art. 91: computable cargado. */
    creditSocialSecurityArt91Declared: Prisma.Decimal;
    /** Ley 27.467 art. 91 aplicado: min(cargado, débito). */
    creditSocialSecurityArt91: Prisma.Decimal;
    /** Saldo técnico a favor del contribuyente del período anterior (lo carga el estudio). */
    previousTechnicalBalance: Prisma.Decimal;
    /** Reducción del saldo técnico (Ley 27.618, art. 12): porcentaje y su importe sobre débito − crédito, si es positivo. */
    technicalReductionPercent: number;
    technicalReduction: Prisma.Decimal;
    /** Saldo técnico con signo: débito − crédito − reducción − saldo técnico anterior. */
    balance: Prisma.Decimal;
    /** Saldo técnico a favor de ARCA (≥ 0). */
    technicalBalanceArca: Prisma.Decimal;
    /** Saldo técnico a favor del contribuyente (≥ 0): se traslada al período siguiente. */
    technicalBalanceInFavor: Prisma.Decimal;
    /** Retenciones + percepciones + percepciones aduaneras de IVA. */
    retentions: Prisma.Decimal;
    /** Retenciones de IVA sufridas. */
    withholdings: Prisma.Decimal;
    /** Percepciones de IVA sufridas (excepto aduaneras). */
    perceptions: Prisma.Decimal;
    /** Percepciones aduaneras de IVA. */
    customsPerceptions: Prisma.Decimal;
    /** Saldo de libre disponibilidad del período anterior, neto de usos. */
    previousFreeBalance: Prisma.Decimal;
    /**
     * Saldo de impuesto: technicalBalanceArca − libre disponibilidad anterior −
     * retenciones y percepciones. Positivo: a pagar a ARCA. Negativo: saldo a
     * favor de libre disponibilidad (nunca incluye el saldo técnico).
     */
    payable: Prisma.Decimal;
    /** Saldo de impuesto a favor de ARCA (≥ 0). */
    balanceToPay: Prisma.Decimal;
    /** Saldo a favor de libre disponibilidad del contribuyente (≥ 0). */
    freeBalanceInFavor: Prisma.Decimal;
  };
  /**
   * IIBB con la estructura de la DDJJ (F.5680 Santa Cruz): impuesto
   * determinado y deducciones por concepto. Retenciones = RETENCION IIBB +
   * SIRTAC (la DDJJ 10/2026 declaró SIRTAC como retenciones); recaudaciones
   * bancarias = SIRCREB.
   */
  iibb: {
    pending?: boolean;
    /** Alícuota única o, por actividad, la efectiva (impuesto / base). */
    rate: Prisma.Decimal;
    base: Prisma.Decimal;
    tax: Prisma.Decimal;
    /** Detalle por actividad; null = cálculo con la alícuota única de la ficha. */
    byActivity: IibbActivityLine[] | null;
    /** Advertencias del cálculo por actividad (alícuotas sin informar, ventas sin actividad). */
    warnings: string[];
    /** Impuesto mínimo mensual (F2): el mayor de las actividades, y si se aplicó. null = sin mínimos. */
    minimum: IibbActivityResult["minimum"];
    /** Adicionales por sigla (p. ej. FFSS) y su total: suman al saldo a pagar. */
    additionals: IibbActivityResult["additionals"];
    additionalsTotal: Prisma.Decimal;
    /** Retenciones + percepciones + aduaneras + recaudaciones bancarias computadas. */
    retentions: Prisma.Decimal;
    withholdings: Prisma.Decimal;
    perceptions: Prisma.Decimal;
    customsPerceptions: Prisma.Decimal;
    bankCollections: Prisma.Decimal;
    previousBalance: Prisma.Decimal;
    paymentsOnAccount: Prisma.Decimal;
    otherCredits: Prisma.Decimal;
    otherDebits: Prisma.Decimal;
    /** Saldo anterior + retenciones/percepciones/recaudaciones + pagos a cuenta + otros créditos. */
    totalDeductions: Prisma.Decimal;
    /** Deducciones de otra jurisdicción, no computadas en esta DDJJ. */
    excludedOtherJurisdictions: Prisma.Decimal;
    /** impuesto + otros débitos − deducciones. Positivo: a favor de la DGR. */
    payable: Prisma.Decimal;
    balanceDgr: Prisma.Decimal;
    balanceTaxpayer: Prisma.Decimal;
  };
}

function isIvaRetention(type: string): boolean {
  return type.includes("IVA");
}

function isIibbRetention(type: string): boolean {
  return type.includes("IIBB") || type === "SIRCREB" || type === "SIRTAC";
}

export function computeLiquidation(period: PeriodForCalc): LiquidationResult {
  const rows = period.invoices.map(normalizeInvoiceRow);
  const sales = rows.filter((i) => i.category === "SALES");
  const purchases = rows.filter((i) => i.category === "PURCHASES");

  const salesTotals: LiquidationTotals = {
    net: sum(sales.map((s) => s.signedNet)),
    vat: sum(sales.map((s) => s.signedVat)),
    total: sum(sales.map((s) => s.signedTotal)),
  };
  const purchasesTotals: LiquidationTotals = {
    net: sum(purchases.map((p) => p.signedNet)),
    vat: sum(purchases.map((p) => p.signedVat)),
    total: sum(purchases.map((p) => p.signedTotal)),
  };

  const ivaDebit = sum(sales.map((s) => s.vatDebit));
  const ivaCreditDirect = sum(purchases.map((p) => p.vatDirectCredit));
  // Falla cerrada: una compra modelada sin sus líneas no permite saber si hay
  // IVA sujeto a prorrateo global.
  if (purchases.some((p) => p.globalProrationVat === null)) {
    throw new Error("Liquidación: faltan las líneas de IVA de las compras (vatLines no cargadas).");
  }
  const globalVats = purchases.map((p) => p.globalProrationVat as Prisma.Decimal);
  const globalProrationVat = sum(globalVats);
  // Notas de crédito (signo negativo): se restituye el IVA completo, sin coeficiente.
  const globalProrationVatCreditNotes = sum(globalVats.filter((v) => v.isNegative()));
  let ivaCreditProrated = D("0");
  if (purchases.some((p) => p.hasGlobalProrationLines === true)) {
    const coefficient = globalCoefficientOf(period.vatSettings);
    if (coefficient === null) throw new MissingGlobalProrationCoefficientError();
    ivaCreditProrated = computeProratedCredit(coefficient, sub(globalProrationVat, globalProrationVatCreditNotes)).plus(globalProrationVatCreditNotes);
  }
  const ivaCreditPurchases = ivaCreditDirect.plus(ivaCreditProrated);
  const negatives = (xs: Prisma.Decimal[]) => sum(xs.filter((v) => v.isNegative())).negated();
  const creditNoteRestitutions = negatives(sales.map((s) => s.vatDebit))
    .plus(negatives(purchases.map((p) => p.vatDirectCredit)))
    .minus(globalProrationVatCreditNotes);

  // Ajustes por contribuciones a la Seguridad Social (importe computable cargado).
  const adjustments = period.vatCreditAdjustments ?? [];
  for (const a of adjustments) {
    if (a.regime !== "LEY_27541_ANEXO_I" && a.regime !== "LEY_27467_ART_91") {
      throw new Error("Liquidación: régimen de ajuste al crédito fiscal desconocido.");
    }
    if (a.computableAmount.isNegative()) throw new Error("Liquidación: ajuste al crédito fiscal negativo.");
  }
  const annexI = sum(adjustments.filter((a) => a.regime === "LEY_27541_ANEXO_I").map((a) => a.computableAmount));
  const art91Declared = sum(adjustments.filter((a) => a.regime === "LEY_27467_ART_91").map((a) => a.computableAmount));
  // Art. 91: antes que los demás créditos y hasta el débito; sin débito, nada.
  const debitCap = ivaDebit.isNegative() ? D("0") : ivaDebit;
  const art91 = art91Declared.greaterThan(debitCap) ? debitCap : art91Declared;

  const creditTurIva = period.vatSettings?.turivaIncluded === true
    ? sum(sales.filter((s) => s.voucherCode !== null && (CODES_T as readonly number[]).includes(s.voucherCode)).map((s) => s.vatDebit))
    : D("0");

  const ivaCredit = sum([ivaCreditPurchases, art91, annexI, creditTurIva]);
  const previous = period.vatSettings?.previousTechnicalBalance ?? D("0");
  if (previous.isNegative()) throw new Error("Liquidación: saldo técnico anterior negativo.");
  const zero = D("0");
  // La ley reduce el saldo deudor del período: antes de restar el saldo técnico anterior.
  const periodBalance = sub(ivaDebit, ivaCredit);
  const technicalReductionPercent = period.vatReductionPercent ?? 0;
  const technicalReduction = periodBalance.isPositive() ? roundMoney(periodBalance.times(technicalReductionPercent).div(100)) : zero;
  const ivaBalance = sub(sub(periodBalance, technicalReduction), previous);
  const technicalBalanceArca = ivaBalance.isPositive() && !ivaBalance.isZero() ? ivaBalance : zero;
  const technicalBalanceInFavor = ivaBalance.isNegative() ? ivaBalance.negated() : zero;
  const ivaRecords = period.taxRecords.filter((t) => isIvaRetention(t.type));
  const customsPerceptions = sum(ivaRecords.filter((t) => t.nature === "CUSTOMS_PERCEPTION").map((t) => t.amount));
  const perceptions = sum(ivaRecords.filter((t) => t.nature !== "CUSTOMS_PERCEPTION" && t.type.includes("PERCEPCION")).map((t) => t.amount));
  const ivaRetentions = sum(ivaRecords.map((t) => t.amount));
  const withholdings = sub(sub(ivaRetentions, perceptions), customsPerceptions);
  const previousFree = period.vatSettings?.previousFreeBalance ?? D("0");
  if (previousFree.isNegative()) throw new Error("Liquidación: saldo de libre disponibilidad anterior negativo.");
  // Libre disponibilidad anterior, retenciones y percepciones sólo cancelan el saldo a favor de ARCA.
  const ivaPayable = sub(sub(technicalBalanceArca, previousFree), ivaRetentions);
  const balanceToPay = ivaPayable.isPositive() && !ivaPayable.isZero() ? ivaPayable : zero;
  const freeBalanceInFavor = ivaPayable.isNegative() ? ivaPayable.negated() : zero;

  const fallbackIibbRate = period.client.fiscalOnly ? zero : period.client.defaultIibbRate ?? zero;
  const iibbSales = sum(sales.map((s) => s.grossIncomeTaxBase));
  let iibbBase = iibbSales;
  let iibbRate = fallbackIibbRate;
  let iibbTax = roundMoney(D(iibbBase).times(iibbRate).div(100));
  let iibbByAct: IibbActivityLine[] | null = null;
  let iibbWarnings: string[] = [];
  let iibbMinimum: IibbActivityResult["minimum"] = null;
  let iibbAdditionals: IibbActivityResult["additionals"] = [];
  if (period.iibbActivities) {
    const r = iibbByActivity(period.iibbActivities.slices, period.iibbActivities.config, fallbackIibbRate);
    // Conciliar ventas antes de costos y exclusiones, incluso si la base por diferencia se limitó a cero.
    const assignedSales = sum(r.lines.map(line => line.difference?.sales ?? line.taxedOnly?.sales ?? line.base));
    if (!assignedSales.equals(iibbSales)) throw new Error("Liquidación: la base de IIBB por actividad no coincide con las ventas del período.");
    iibbBase = r.base;
    iibbRate = r.effectiveRate;
    iibbTax = r.tax;
    iibbByAct = r.lines;
    iibbWarnings = r.warnings;
    iibbMinimum = r.minimum;
    iibbAdditionals = r.additionals;
  }
  const pending = period.client.fiscalOnly && (!iibbByAct || iibbByAct.some(l=>l.rateSource==="FALLBACK"));
  const iibbJur = period.client.iibbJurisdiction ?? null;
  const iibbAll = period.taxRecords.filter((t) => isIibbRetention(t.type));
  const counted = iibbAll.filter((t) => iibbJur === null || t.jurisdictionCode == null || t.jurisdictionCode === iibbJur);
  const excludedOther = sum(iibbAll.filter((t) => !counted.includes(t)).map((t) => t.amount));
  const ofTypes = (...types: string[]) => sum(counted.filter((t) => types.includes(t.type)).map((t) => t.amount));
  const iibbCustoms = sum(counted.filter((t) => t.type === "PERCEPCION IIBB" && t.nature === "CUSTOMS_PERCEPTION").map((t) => t.amount));
  const iibbPerceptions = sub(ofTypes("PERCEPCION IIBB"), iibbCustoms);
  const iibbWithholdings = ofTypes("RETENCION IIBB", "SIRTAC");
  const iibbBank = ofTypes("SIRCREB");
  const iibbRetentions = sum(counted.map((t) => t.amount));
  const pos = period.iibbPosition;
  for (const v of [pos?.previousBalance, pos?.paymentsOnAccount, pos?.otherCredits, pos?.otherDebits]) {
    if (v && v.isNegative()) throw new Error("Liquidación: importe negativo en la posición de IIBB.");
  }
  const iibbPrev = pos?.previousBalance ?? D("0");
  const iibbPayments = pos?.paymentsOnAccount ?? D("0");
  const iibbOtherCredits = pos?.otherCredits ?? D("0");
  const iibbOtherDebits = pos?.otherDebits ?? D("0");
  const iibbDeductions = sum([iibbPrev, iibbRetentions, iibbPayments, iibbOtherCredits]);
  // Adicionales (p. ej. FFSS): débitos que se suman al impuesto, como en la DDJJ DJ2.1 de AREF.
  const iibbAdditionalsTotal = sum(iibbAdditionals.map((a) => a.amount));
  const iibbPayable = sub(iibbTax.plus(iibbAdditionalsTotal).plus(iibbOtherDebits), iibbDeductions);

  return {
    sales: salesTotals,
    purchases: purchasesTotals,
    iva: {
      debit: ivaDebit,
      credit: ivaCredit,
      creditPurchases: ivaCreditPurchases,
      creditDirect: ivaCreditDirect,
      creditProrated: ivaCreditProrated,
      globalProrationVat,
      globalProrationVatCreditNotes,
      creditNoteRestitutions,
      creditTurIva,
      creditSocialSecurityAnnexI: annexI,
      creditSocialSecurityArt91Declared: art91Declared,
      creditSocialSecurityArt91: art91,
      previousTechnicalBalance: previous,
      technicalReductionPercent,
      technicalReduction,
      balance: ivaBalance,
      technicalBalanceArca,
      technicalBalanceInFavor,
      retentions: ivaRetentions,
      withholdings,
      perceptions,
      customsPerceptions,
      previousFreeBalance: previousFree,
      payable: ivaPayable,
      balanceToPay,
      freeBalanceInFavor,
    },
    iibb: {
      ...(pending ? {pending:true} : {}),
      rate: iibbRate,
      base: iibbBase,
      tax: iibbTax,
      byActivity: iibbByAct,
      warnings: iibbWarnings,
      minimum: iibbMinimum,
      additionals: iibbAdditionals,
      additionalsTotal: iibbAdditionalsTotal,
      retentions: iibbRetentions,
      withholdings: iibbWithholdings,
      perceptions: iibbPerceptions,
      customsPerceptions: iibbCustoms,
      bankCollections: iibbBank,
      previousBalance: iibbPrev,
      paymentsOnAccount: iibbPayments,
      otherCredits: iibbOtherCredits,
      otherDebits: iibbOtherDebits,
      totalDeductions: iibbDeductions,
      excludedOtherJurisdictions: excludedOther,
      payable: iibbPayable,
      balanceDgr: iibbPayable.isPositive() && !iibbPayable.isZero() ? iibbPayable : D("0"),
      balanceTaxpayer: iibbPayable.isNegative() ? iibbPayable.negated() : D("0"),
    },
  };
}

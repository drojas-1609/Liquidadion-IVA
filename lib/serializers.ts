import "server-only";
import { Prisma } from "@prisma/client";
import type { LiquidationResult } from "./liquidation-calc";

/**
 * Serialización explícita de los modelos con campos Decimal.
 *
 * El contrato de API expone TODOS los decimales como `string`. No se depende
 * de `Prisma.Decimal.toJSON()` implícito: cada campo se convierte acá.
 * - Importes: `.toFixed(2)` (escala fija 2).
 * - Alícuotas: `.toString()` (forma canónica, hasta 6 decimales).
 */

const money = (d: Prisma.Decimal): string => d.toFixed(2);
const rate = (d: Prisma.Decimal): string => d.toString();
const iso = (d: Date): string => d.toISOString();

export interface ClientDTO {
  id: string;
  name: string;
  cuit: string;
  condition: string;
  address: string | null;
  defaultIibbRate: string;
  /** Contacto confirmado por el estudio; null = pendiente (cliente histórico). */
  phone: string | null;
  contactEmail: string | null;
  /** Inscripción IIBB informativa; null = sin clasificar. */
  iibbRegistration: string | null;
  createdAt: string;
  updatedAt: string;
}

export function serializeClient(c: {
  id: string;
  name: string;
  cuit: string;
  condition: string;
  address: string | null;
  defaultIibbRate: Prisma.Decimal;
  phone?: string | null;
  contactEmail?: string | null;
  iibbRegistration?: string | null;
  createdAt: Date;
  updatedAt: Date;
}): ClientDTO {
  return {
    id: c.id,
    name: c.name,
    cuit: c.cuit,
    condition: c.condition,
    address: c.address,
    defaultIibbRate: rate(c.defaultIibbRate),
    phone: c.phone ?? null,
    contactEmail: c.contactEmail ?? null,
    iibbRegistration: c.iibbRegistration ?? null,
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  };
}

export interface PeriodDTO {
  id: string;
  clientId: string;
  month: number;
  year: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Period no tiene campos Decimal. Se serializa igual para NO exponer campos
 * internos (organizationId, createdById, updatedById): contrato mínimo.
 */
export function serializePeriod(p: {
  id: string;
  clientId: string;
  month: number;
  year: number;
  createdAt: Date;
  updatedAt: Date;
}): PeriodDTO {
  return {
    id: p.id,
    clientId: p.clientId,
    month: p.month,
    year: p.year,
    createdAt: iso(p.createdAt),
    updatedAt: iso(p.updatedAt),
  };
}

export interface InvoiceDTO {
  id: string;
  // Columnas heredadas (semántica anterior; nullable desde la Fase A).
  date: string | null;
  type: string | null;
  pointOfSale: number;
  number: number;
  entityName: string | null;
  entityCuit: string | null;
  netAmount: string;
  vatRate: string | null;
  vatAmount: string;
  totalAmount: string;
  category: string;
  periodId: string;
  // Modelo contable (Fase A). NULL en filas heredadas sin representar.
  voucherCode: number | null;
  /** `AAAA-MM-DD`, sin zona horaria. */
  voucherDate: string | null;
  currencyCode: string | null;
  exchangeRate: string | null;
  taxedNetAmount: string | null;
  totalVatAmount: string | null;
  directComputableVatCreditAmount: string | null;
  reportedComputableVatCreditAmount: string | null;
  netWithoutVatBreakdownAmount: string | null;
  grossIncomeTaxBaseAmount: string | null;
  voucherTotalAmount: string | null;
  turivaRefundAmount: string | null;
  lidSection: string | null;
  // PR B (expand). NULL en filas heredadas o importadas.
  counterpartyVatConditionCode: number | null;
  turivaRelationCode: string | null;
  voucherVariant: string | null;
}

type Dec = Prisma.Decimal;
const moneyOrNull = (d: Dec | null | undefined): string | null => (d == null ? null : money(d));

export function serializeInvoice(i: {
  id: string;
  date: Date | null;
  type: string | null;
  pointOfSale: number;
  number: number;
  entityName: string | null;
  entityCuit: string | null;
  netAmount: Dec;
  vatRate: Dec | null;
  vatAmount: Dec;
  totalAmount: Dec;
  category: string;
  periodId: string;
  voucherCode?: number | null;
  voucherDate?: Date | null;
  currencyCode?: string | null;
  exchangeRate?: Dec | null;
  taxedNetAmount?: Dec | null;
  totalVatAmount?: Dec | null;
  directComputableVatCreditAmount?: Dec | null;
  reportedComputableVatCreditAmount?: Dec | null;
  netWithoutVatBreakdownAmount?: Dec | null;
  grossIncomeTaxBaseAmount?: Dec | null;
  voucherTotalAmount?: Dec | null;
  turivaRefundAmount?: Dec | null;
  lidSection?: string | null;
  counterpartyVatConditionCode?: number | null;
  turivaRelationCode?: string | null;
  voucherVariant?: string | null;
}): InvoiceDTO {
  return {
    id: i.id,
    date: i.date ? iso(i.date) : null,
    type: i.type,
    pointOfSale: i.pointOfSale,
    number: i.number,
    entityName: i.entityName,
    entityCuit: i.entityCuit,
    netAmount: money(i.netAmount),
    vatRate: i.vatRate == null ? null : rate(i.vatRate),
    vatAmount: money(i.vatAmount),
    totalAmount: money(i.totalAmount),
    category: i.category,
    periodId: i.periodId,
    voucherCode: i.voucherCode ?? null,
    voucherDate: i.voucherDate ? iso(i.voucherDate).slice(0, 10) : null,
    currencyCode: i.currencyCode ?? null,
    exchangeRate: i.exchangeRate == null ? null : i.exchangeRate.toString(),
    taxedNetAmount: moneyOrNull(i.taxedNetAmount),
    totalVatAmount: moneyOrNull(i.totalVatAmount),
    directComputableVatCreditAmount: moneyOrNull(i.directComputableVatCreditAmount),
    reportedComputableVatCreditAmount: moneyOrNull(i.reportedComputableVatCreditAmount),
    netWithoutVatBreakdownAmount: moneyOrNull(i.netWithoutVatBreakdownAmount),
    grossIncomeTaxBaseAmount: moneyOrNull(i.grossIncomeTaxBaseAmount),
    voucherTotalAmount: moneyOrNull(i.voucherTotalAmount),
    turivaRefundAmount: moneyOrNull(i.turivaRefundAmount),
    lidSection: i.lidSection ?? null,
    counterpartyVatConditionCode: i.counterpartyVatConditionCode ?? null,
    turivaRelationCode: i.turivaRelationCode ?? null,
    voucherVariant: i.voucherVariant ?? null,
  };
}

export interface TaxRecordDTO {
  id: string;
  date: string;
  type: string;
  amount: string;
  description: string | null;
  periodId: string;
  /** Token de concurrencia: `updatedAt` ISO exacto (milisegundos, `Z`). */
  updatedAt: string;
}

export function serializeTaxRecord(t: {
  id: string;
  date: Date;
  type: string;
  amount: Prisma.Decimal;
  description: string | null;
  periodId: string;
  updatedAt: Date;
}): TaxRecordDTO {
  return {
    id: t.id,
    date: iso(t.date),
    type: t.type,
    amount: money(t.amount),
    description: t.description,
    periodId: t.periodId,
    updatedAt: iso(t.updatedAt),
  };
}

export interface LiquidationDTO {
  sales: { net: string; vat: string; total: string };
  purchases: { net: string; vat: string; total: string };
  iva: {
    debit: string;
    /** Total del crédito fiscal del período = compras + ajustes aplicados. */
    credit: string;
    /** Crédito por compras = directo + prorrateo global. */
    creditPurchases: string;
    creditDirect: string;
    creditProrated: string;
    /** IVA sujeto a prorrateo global (base del prorrateo). */
    globalProrationVat: string;
    /** Parte de las notas de crédito (≤ 0), restituida completa. */
    globalProrationVatCreditNotes: string;
    /** Crédito fiscal por TurIVA. */
    creditTurIva: string;
    creditSocialSecurityAnnexI: string;
    creditSocialSecurityArt91Declared: string;
    creditSocialSecurityArt91: string;
    previousTechnicalBalance: string;
    /** Reducción del saldo técnico (Ley 27.618, art. 12): se omite si no aplica. */
    technicalReductionPercent?: number;
    technicalReduction?: string;
    /** Saldo técnico con signo (débito − crédito − reducción − saldo técnico anterior). */
    balance: string;
    technicalBalanceArca: string;
    technicalBalanceInFavor: string;
    retentions: string;
    withholdings: string;
    perceptions: string;
    customsPerceptions: string;
    previousFreeBalance: string;
    payable: string;
    balanceToPay: string;
    freeBalanceInFavor: string;
  };
  iibb: {
    rate: string; base: string; tax: string; retentions: string; payable: string;
    withholdings: string; perceptions: string; customsPerceptions: string; bankCollections: string; previousBalance: string; paymentsOnAccount: string; otherCredits: string; otherDebits: string; totalDeductions: string; excludedOtherJurisdictions: string; balanceDgr: string; balanceTaxpayer: string;
    /** Detalle por actividad (null: alícuota única de la ficha). */
    byActivity?: { code: string; description: string; base: string; rate: string; tax: string; rateSource: string; sources: string[]; additional?: { label: string; rate: string; amount: string }; difference?: { sales: string; providers: string; adjustment: string; cost: string; clamped: boolean }; taxedOnly?: { sales: string; excluded: string; basis: string } }[] | null;
    warnings?: string[];
    /** Mínimo mensual (F2): se omite sin mínimos. */
    minimum?: { amount: string; code: string; calculatedTax: string; applied: boolean };
    additionals?: { label: string; amount: string }[];
    additionalsTotal?: string;
  };
}

/** Serializa el resultado (todo Prisma.Decimal) de computeLiquidation a strings. */
export function serializeLiquidation(r: LiquidationResult): LiquidationDTO {
  return {
    sales: { net: money(r.sales.net), vat: money(r.sales.vat), total: money(r.sales.total) },
    purchases: { net: money(r.purchases.net), vat: money(r.purchases.vat), total: money(r.purchases.total) },
    iva: {
      debit: money(r.iva.debit),
      credit: money(r.iva.credit),
      creditPurchases: money(r.iva.creditPurchases),
      creditDirect: money(r.iva.creditDirect),
      creditProrated: money(r.iva.creditProrated),
      globalProrationVat: money(r.iva.globalProrationVat),
      globalProrationVatCreditNotes: money(r.iva.globalProrationVatCreditNotes),
      creditTurIva: money(r.iva.creditTurIva),
      creditSocialSecurityAnnexI: money(r.iva.creditSocialSecurityAnnexI),
      creditSocialSecurityArt91Declared: money(r.iva.creditSocialSecurityArt91Declared),
      creditSocialSecurityArt91: money(r.iva.creditSocialSecurityArt91),
      previousTechnicalBalance: money(r.iva.previousTechnicalBalance),
      ...(r.iva.technicalReductionPercent ? { technicalReductionPercent: r.iva.technicalReductionPercent, technicalReduction: money(r.iva.technicalReduction) } : {}),
      balance: money(r.iva.balance),
      technicalBalanceArca: money(r.iva.technicalBalanceArca),
      technicalBalanceInFavor: money(r.iva.technicalBalanceInFavor),
      retentions: money(r.iva.retentions),
      withholdings: money(r.iva.withholdings),
      perceptions: money(r.iva.perceptions),
      customsPerceptions: money(r.iva.customsPerceptions),
      previousFreeBalance: money(r.iva.previousFreeBalance),
      payable: money(r.iva.payable),
      balanceToPay: money(r.iva.balanceToPay),
      freeBalanceInFavor: money(r.iva.freeBalanceInFavor),
    },
    iibb: {
      rate: rate(r.iibb.rate),
      base: money(r.iibb.base),
      tax: money(r.iibb.tax),
      retentions: money(r.iibb.retentions),
      payable: money(r.iibb.payable),
      withholdings: money(r.iibb.withholdings),
      perceptions: money(r.iibb.perceptions),
      customsPerceptions: money(r.iibb.customsPerceptions),
      bankCollections: money(r.iibb.bankCollections),
      previousBalance: money(r.iibb.previousBalance),
      paymentsOnAccount: money(r.iibb.paymentsOnAccount),
      otherCredits: money(r.iibb.otherCredits),
      otherDebits: money(r.iibb.otherDebits),
      totalDeductions: money(r.iibb.totalDeductions),
      excludedOtherJurisdictions: money(r.iibb.excludedOtherJurisdictions),
      balanceDgr: money(r.iibb.balanceDgr),
      balanceTaxpayer: money(r.iibb.balanceTaxpayer),
      // Sin detalle por actividad (cálculo de alícuota única) la clave se omite.
      ...(r.iibb.byActivity
        ? { byActivity: r.iibb.byActivity.map((l) => ({ code: l.code ?? "", description: l.description, base: money(l.base), rate: rate(l.rate), tax: money(l.tax), rateSource: l.rateSource, sources: l.sources, ...(l.additional ? { additional: { label: l.additional.label, rate: rate(l.additional.rate), amount: money(l.additional.amount) } } : {}), ...(l.difference ? { difference: { sales: money(l.difference.sales), providers: money(l.difference.providers), adjustment: money(l.difference.adjustment), cost: money(l.difference.cost), clamped: l.difference.clamped } } : {}), ...(l.taxedOnly ? { taxedOnly: { sales: money(l.taxedOnly.sales), excluded: money(l.taxedOnly.excluded), basis: l.taxedOnly.basis } } : {}) })) }
        : {}),
      warnings: r.iibb.warnings,
      ...(r.iibb.additionals.length > 0
        ? { additionals: r.iibb.additionals.map((a) => ({ label: a.label, amount: money(a.amount) })), additionalsTotal: money(r.iibb.additionalsTotal) }
        : {}),
      ...(r.iibb.minimum
        ? { minimum: { amount: money(r.iibb.minimum.amount), code: r.iibb.minimum.code, calculatedTax: money(r.iibb.minimum.calculatedTax), applied: r.iibb.minimum.applied } }
        : {}),
    },
  };
}

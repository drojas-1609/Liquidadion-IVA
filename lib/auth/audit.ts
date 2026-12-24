import "server-only";

import type { Prisma } from "@prisma/client";

/**
 * Traza de auditoría (Tarea 3B).
 *
 * `recordAudit` se ejecuta SIEMPRE dentro del mismo `prisma.$transaction` que la
 * escritura de negocio: si la auditoría falla, la operación entera hace
 * rollback ("una operación de negocio no queda confirmada sin su auditoría").
 *
 * `sanitizeAuditMetadata` es una allow-list POR ACCIÓN. Nada fuera de la lista
 * se persiste. Nunca: contraseñas, tokens, cookies, claves, cadenas de
 * conexión, JWT, headers, cuerpos completos, importes fiscales, ni el CUIT (ni la
 * dirección) del propio cliente (queda en la fila Client y en `targetId`).
 */

export const AUDIT_ACTIONS = [
  // Emitidas en 3B
  "client.create",
  "period.create",
  "invoice.create",
  "taxrecord.create",
  "liquidation.export",
  // Gestión de clientes
  "client.update",
  "client.delete",
  // Gestión de períodos
  "period.delete",
  // Cierre y reapertura de períodos
  "period.close",
  "period.reopen",
  // Configuración de IVA del período (declarada en Fase A; se emitirá cuando
  // exista el endpoint que modifique PeriodVatSettings).
  "period.vat_settings_change",
  // Posición de IVA cargada por el estudio (PUT /api/periods/[id]/vat-position):
  // saldo técnico anterior y ajustes al crédito fiscal por contribuciones.
  "period.vat_position_change",
  "period.iibb_position_change",
  // Corrección de comprobantes manuales (PATCH / DELETE /api/invoices/[id])
  "invoice.update",
  "invoice.delete",
  // Ficha de proveedor o cliente (PUT /api/clients/[id]/counterparties, módulo Comprobantes)
  "counterparty.update",
  // Sugerencia de cuentas con IA en la ficha (POST /api/clients/[id]/counterparties/suggest-account): no guarda nada en la ficha.
  "counterparty.suggest_account",
  // Fichas automáticas: alta al importar, actividades desde el padrón de ARCA y avisos de cambio.
  "counterparty.import_create",
  "counterparty.arca_refresh",
  "counterparty.arca_change",
  "counterparty.arca_change_ack",
  // Ejercicios contables y asiento de apertura (Contabilidad).
  "fiscal_year.create",
  "fiscal_year.opening_save",
  "fiscal_year.close",
  "fiscal_year.reopen",
  "fiscal_year.reopen_notice",
  // Reglas de sugerencia de cuentas del cliente (POST / DELETE /api/clients/[id]/account-rules).
  "account_rule.save",
  "account_rule.delete",
  // Pagos y conciliación (cuentas bancarias, extractos, imputación, asiento mensual)
  "bank.invoice_payment",
  "bank.workbook",
  "bank.account_save",
  "bank.statement_import",
  "bank.movement_assign",
  "bank.movement_bulk_assign",
  "bank.entry_generate",
  // Cambio de período IVA de una compra (POST /api/invoices/[id]/period, módulo Comprobantes)
  "invoice.move_period",
  // Importación masiva del Libro IVA Digital (TXT de comprobantes y alícuotas):
  // una fila por confirmación, con conteos y huella de los archivos. Se escribe
  // en la MISMA transacción que los comprobantes: si existe, la operación
  // (operationId) se aplicó completa.
  "invoice.import",
  // Confirmación que terminó con error DESPUÉS de revertirse: no escribió nada.
  // Permite consultar el resultado si la respuesta no llegó al navegador.
  "invoice.import.failed",
  // Pendientes de importación (POST /api/import-pending/[id], módulo Comprobantes A2)
  "invoice.import_pending.confirm",
  "invoice.import_pending.discard",
  // Importación de retenciones o percepciones de IVA (descargas de ARCA): una fila por confirmación.
  "taxrecord.import",
  // Deducciones de IIBB informadas por el fisco (POST /api/periods/[id]/iibb-import).
  "taxrecord.iibb_import",
  // Conciliación a pedido de las percepciones de las compras (lib/invoice-perceptions).
  "taxrecord.invoice_perceptions",
  // Clasificaciones para la presentación, por lote (PATCH /api/periods/[id]/invoice-classification).
  "invoice.classification_change",
  "invoice.purchase_account_change",
  // Nota del papel de trabajo del comprobante (sin el texto en la auditoría).
  "invoice.note_change",
  // Regla por proveedor para «Otros tributos» (sin el CUIT en la auditoría).
  "supplier.other_taxes_rule",
  // Descarga del paquete de presentación de IVA (borrador o versión cerrada).
  "vat.package.export",
  // Carga del Libro IVA en el borrador del Portal IVA: inicio y resultado (PRE-01, etapa 1).
  "vat.filing.load",
  "vat.filing.configure",
  "vat.filing.receipts",
  // Aviso al cliente con los comprobantes de lo presentado (lo envía Dero Gestión).
  "client.dispatch.create",
  "client.dispatch.cancel",
  // Pago de una declaración: VEP cargado, vencimiento, comprobante descartado o marcada como pagada.
  "tax.due.update",
  // Alta de un cliente como emisor de comprobantes: comprobación en ARCA y punto de venta elegido.
  "client.billing_issuer",
  "client.billing_product",
  // Comprobante emitido: pedido, autorizado o rechazado. Sin CUIT, nombres ni importes.
  "billing.voucher",
  // Gmail del cliente: enlace creado, vinculado o desvinculado, y envíos. NUNCA direcciones ni el enlace.
  "client.mailbox",
  // Acceso del cliente para emitir: invitado, aceptado o quitado. NUNCA la dirección.
  "client.portal",
  "billing.voucher_email",
  // Ingreso directo a ARCA con la clave guardada: quién, qué cliente y resultado. NUNCA la clave ni el pase.
  "client.arca_login",
  // Presentación del Libro IVA: confirmación, reserva del clic y resultado (PRE-01, etapa 2).
  "vat.filing.submit",
  "iibb.f5680.export",
  "iibb.lot.export",
  "tax.review",
  "taxrecord.carry_period",
  "invoice.tributes_sync",
  "chart.account_create",
  "chart.account_update",
  "chart.subaccount_create",
  "client.arca_constancia",
  "client.iibb_activity_config",
  "client.gross_income_year",
  "client.income_tax_year",
  "client.iibb_annual_review",
  "invoice.iibb_activity",
  "period.cm_saved",
  "invoice.cm_rule",
  "client.cm_point",
  "period.iibb_cost_adjustment",
  "invoice.iibb_cost_split",
  "chart.model_apply",
  "chart.import",
  "client.accounting_profile",
  "client.vat_reduction",
  "journal.entry_generate",
  "journal.tax_payment",
  "journal.entry_delete",
  "journal.entry_manual",
  "journal.entry_update",
  "drive.connect",
  "drive.disconnect",
  "drive.backup_upload",
  "payroll.f931_save",
  "payroll.zone_update",
  "payroll.union_slip",
  "payroll.union_slip_delete",
  // Consulta a ARCA en producción: quién, organización, cuándo (createdAt) y resultado.
  // Dos filas por consulta con el mismo targetId interno: intento (STARTED) y resultado.
  "arca.cuit_lookup",
  // EECC (datos societarios, registros, atributos del plan, ejercicio y
  // contadores del estudio). Sin nombres, CUIT ni importes.
  "eecc.corporate_save",
  "eecc.record_create",
  "eecc.record_update",
  "eecc.record_delete",
  "eecc.chart_attributes_save",
  "eecc.chart_attributes_suggest",
  "eecc.fiscal_year_save",
  "eecc.axi_compute",
  "eecc.axi_tolerance",
  "eecc.axi_justify",
  "eecc.axi_post",
  "eecc.axi_unpost",
  "eecc.fixed_asset_create",
  "eecc.fixed_asset_update",
  "eecc.fixed_asset_delete",
  "eecc.depreciation_compute",
  "eecc.depreciation_post",
  "eecc.depreciation_unpost",
  "eecc.inventory_import",
  "eecc.inventory_clear",
  "eecc.inventory_compute",
  "eecc.inventory_post",
  "eecc.inventory_unpost",
  "eecc.adjustment_propose",
  "eecc.adjustment_accept",
  "eecc.adjustment_reject",
  "eecc.adjustment_reopen",
  "eecc.adjustment_delete",
  "eecc.investment_import",
  "eecc.investment_clear",
  "eecc.investment_compute",
  "eecc.investment_post",
  "eecc.investment_unpost",
  "eecc.comparative_import",
  "eecc.comparative_save",
  "eecc.comparative_confirm",
  "eecc.comparative_delete",
  "eecc.entry_class",
  "eecc.note_text",
  "eecc.memoria_save",
  "eecc.memoria_approve",
  "eecc.audit_report_save",
  "eecc.audit_report_date",
  "eecc.pre_close",
  "eecc.review",
  "eecc.issue",
  "eecc.auditor_create",
  "eecc.auditor_update",
  "eecc.index_import",
  "eecc.index_revision_accept",
  // Usuarios del estudio (Configuración → Usuarios). Sin correos, nombres ni
  // listas de clientes: sólo rol, alcance, cantidad de clientes y módulos.
  "member.invite",
  "member.invite_resend",
  "member.invite_revoke",
  "member.invite_accept",
  "member.permissions_change",
  "member.disable",
  "member.enable",
  // Reservadas para 3B+ (NO se emiten todavía; declaradas para no migrar luego)
  "period.update",
  "taxrecord.update",
  "taxrecord.delete",
  "member.add",
  "member.remove",
  "member.role_change",
  "org.config_change",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Claves permitidas en `metadata`, por acción. Vacío => siempre `{}`. */
const METADATA_ALLOW: Record<AuditAction, readonly string[]> = {
  // NO cuit ni contactos. iibbRegistration: categoría (enum), no dato personal.
  "client.create": ["condition", "iibbRegistration"],
  "period.create": ["clientId", "month", "year"],
  // Fase A: voucherCode (código oficial) reemplaza a `type`. Sin CUIT, nombres ni importes.
  "invoice.create": ["periodId", "category", "voucherCode"],
  // Sin CUIT, nombres ni importes: conteos por estado, pestaña y huella (sha256) de cada archivo.
  "invoice.import": [
    "periodId",
    "category",
    "format",
    "importedCount",
    "turivaCount",
    "duplicateCount",
    "reviewCount",
    "errorCount",
    "vouchersFileSha256",
    "aliquotsFileSha256",
    "operationId",
    // Comprobantes eliminados de la app que el usuario confirmó volver a importar.
    "reimportedDeletedCount",
  ],
  // Sólo el identificador de la operación, el libro, el formato y el código del error.
  "invoice.import.failed": ["operationId", "attemptId", "periodId", "category", "format", "code", "httpStatus"],
  // Sin importes, CUIT ni nombres de la contraparte.
  "invoice.import_pending.confirm": ["periodId", "category", "invoiceId", "voucherCode", "pointOfSale", "number", "edited"],
  "invoice.import_pending.discard": ["periodId", "category", "voucherCode", "pointOfSale", "number"],
  "taxrecord.create": ["periodId", "type"],
  "liquidation.export": [
    "periodId",
    "clientId",
    "month",
    "year",
    "invoiceCount",
    "taxRecordCount",
  ],
  // changedFields: NOMBRES de campo separados por coma, nunca valores (ni
  // teléfono, email, actividades o alícuotas). NO cuit.
  "client.update": ["changedFields", "condition", "iibbRegistration"],
  "client.delete": ["condition"], // NO cuit, nombre ni dirección
  "period.delete": ["clientId", "month", "year"],
  // Sin texto libre, CUIT, nombres ni importes. version: número de la versión
  // cerrada (cierre) o reemplazada (reapertura). El motivo de la reapertura se
  // guarda en la versión reemplazada; acá sólo su longitud.
  "period.close": ["clientId", "month", "year", "version", "packageReady"],
  "period.reopen": ["clientId", "month", "year", "version", "reasonLength"],
  // Conteos por estado y huella del archivo. NUNCA importes, CUIT ni números de comprobante.
  "taxrecord.import": ["periodId", "kind", "layout", "importedCount", "duplicateCount", "reviewCount", "errorCount", "fileSha256"],
  "taxrecord.iibb_import": ["periodId", "format", "importedCount", "duplicateCount", "reviewCount", "errorCount", "fileSha256"],
  "taxrecord.invoice_perceptions": ["periodId", "changes"],
  // Por lote: cantidad de comprobantes y NOMBRES de los campos cambiados.
  "invoice.purchase_account_change": ["periodId", "savedSupplierRule"],
  "invoice.note_change": ["periodId", "hasNote"],
  "supplier.other_taxes_rule": ["periodId", "kind", "changes"],
  "invoice.classification_change": ["periodId", "category", "count", "changedFields"],
  // Modo (DRAFT/FINAL), versión y huella del ZIP entregado. Sin importes.
  "vat.filing.configure": ["enabled"],
  "vat.filing.receipts": ["periodId", "clientId"],
  "client.arca_login": ["status", "envelope"],
  "tax.due.update": ["periodId", "clientId", "tax", "change"],
  "client.dispatch.create": ["periodId", "clientId", "tax", "kind", "sha256"],
  "client.billing_issuer": ["service", "status", "point", "enabled", "logo"],
  "client.billing_product": ["change"],
  "billing.voucher": ["service", "voucherCode", "pointOfSale", "number", "status"],
  "client.mailbox": ["change"],
  "client.portal": ["change"],
  "billing.voucher_email": ["status"],
  "client.dispatch.cancel": ["periodId", "clientId", "tax"],
  "vat.filing.submit": ["periodId", "clientId", "month", "year", "contentHash", "status", "errorCode", "target"],
  "vat.filing.load": ["periodId", "clientId", "month", "year", "contentHash", "status", "errorCode"],
  "vat.package.export": ["periodId", "clientId", "month", "year", "mode", "version", "packageSha256"],
  "iibb.f5680.export": ["periodId", "kind", "count", "fileSha256"],
  "iibb.lot.export": ["periodId","kind","count","fileSha256"],
  "tax.review": ["periodId","kind"],
  "taxrecord.carry_period": ["fromPeriodId", "toPeriodId"],
  "invoice.tributes_sync": ["periodId", "applied", "pending", "excludedSuppliers", "filesSha256"],
  "chart.account_create": ["code", "role"],
  "chart.account_update": ["code", "changedFields"],
  // Subcuenta: códigos de la nueva y de la madre, uso automático heredado y movimientos pasados (cantidad).
  "chart.subaccount_create": ["code", "parentCode", "role", "movedLines"],
  // Constancia de inscripción cargada: fecha de emisión, verificador y si se encoló para Drive.
  "client.arca_constancia": ["issuedOn", "verifier", "queued"],
  // IIBB por actividad: actividad principal y cantidad de puntos de venta asignados.
  "client.iibb_activity_config": ["principalCode", "posCount", "providersCount"],
  // Ingresos brutos anuales (tramos de alícuota): año y si se cargó o se borró; nunca el monto.
  "client.gross_income_year": ["incomeYear", "cleared"],
  "client.income_tax_year": ["year"],
  // Revisión anual de alícuotas: año y cantidad de alícuotas confirmadas; nunca las tasas.
  "client.iibb_annual_review": ["fiscalYear", "count"],
  // Corrección manual de actividad de IIBB: cantidad de comprobantes y período.
  "invoice.iibb_activity": ["count", "periodId", "code"],
  "period.cm_saved": ["periodId"],
  "invoice.cm_rule": ["periodId", "target", "jurisdiction", "article"],
  "client.cm_point": ["pointOfSale", "jurisdiction", "since", "until", "article"],
  // Ajustes del costo de prestadores (base por diferencia): cantidad; nunca importes ni notas.
  "period.iibb_cost_adjustment": ["count"],
  // Reparto manual del costo de una compra entre actividades: cantidad de partes; nunca importes.
  "invoice.iibb_cost_split": ["periodId", "count"],
  "chart.model_apply": ["model", "accounts"],
  "chart.import": ["mode", "created", "updated", "removed"],
  "client.accounting_profile": ["mipymeCategory", "chartModel", "accountsCreated"],
  "journal.entry_generate": ["kind", "number", "replaced"],
  "journal.tax_payment": ["tax", "number", "idcbPercent"],
  "journal.entry_delete": ["kind", "number"],
  "journal.entry_manual": ["number", "lines"],
  "journal.entry_update": ["kind", "number", "lines"],
  "drive.connect": ["rootFolderName"],
  "drive.disconnect": [],
  "drive.backup_upload": ["category", "queued"],
  "payroll.f931_save": ["zoneCode", "entryNumber"],
  "client.vat_reduction": ["firstYear"],
  "payroll.zone_update": ["zoneCode"],
  "payroll.union_slip": ["union", "paid", "accrualNumber"],
  "payroll.union_slip_delete": ["union"],
  // Reconstruye cómo se obtuvo una liquidación. Coeficientes como strings
  // decimales EXACTOS (nunca float). Sin CUIT, nombres ni importes.
  "period.vat_settings_change": [
    "changedFields",
    "prorationModeBefore",
    "prorationModeAfter",
    "coefficientBefore",
    "coefficientAfter",
    "coefficientStatusBefore",
    "coefficientStatusAfter",
    "turivaIncludedBefore",
    "turivaIncludedAfter",
  ],
  // Sólo NOMBRES de campo y regímenes (catálogo cerrado). NUNCA importes ni
  // referencias (texto libre).
  "period.vat_position_change": ["changedFields", "regimesBefore", "regimesAfter"],
  "period.iibb_position_change": ["changedFields"],
  "period.update": [],
  // Corrección de comprobantes manuales. Identifican el comprobante (código,
  // punto de venta y número) sin datos personales ni importes. Los "Before" y
  // la baja salen de la fila BLOQUEADA; los "After", de lo normalizado por el
  // servidor. changedFields: NOMBRES de campo separados por coma, nunca valores.
  // NUNCA importes, alícuotas, CUIT, documento, nombre ni valores sin normalizar.
  "invoice.update": [
    "periodId",
    "category",
    "voucherCodeBefore",
    "voucherCodeAfter",
    "pointOfSaleBefore",
    "pointOfSaleAfter",
    "numberBefore",
    "numberAfter",
    "changedFields",
    // Procedencia del comprobante (MANUAL / IMPORT): se conserva al corregirlo.
    "source",
  ],
  // source: MANUAL / IMPORT. Un IMPORT eliminado deja además InvoiceImportDeletion (sin datos de la contraparte).
  "invoice.delete": ["periodId", "category", "voucherCode", "pointOfSale", "number", "source"],
  // Sin nombre ni número de documento: sólo conteos.
  "counterparty.update": ["category", "docType", "created", "periods", "renamed", "conditionSet", "conditionSkipped", "purchaseAccount", "iibbProvider"],
  // Sin nombre, documento ni actividades: sólo el resultado y el modelo.
  "counterparty.suggest_account": ["category", "result", "model", "activities", "accounts"],
  // Sin nombres ni documentos: conteos y códigos de actividad del nomenclador de ARCA.
  "counterparty.import_create": ["category", "created", "source"],
  "counterparty.arca_refresh": ["checked", "found", "notFound", "errors", "changed", "stopped", "pending"],
  "counterparty.arca_change": ["previous", "current"],
  "counterparty.arca_change_ack": ["count"],
  // Sin importes ni cuentas: fechas, libro y conteos.
  "fiscal_year.create": ["startDate", "endDate"],
  "fiscal_year.close": ["endDate", "nextFiscalYearId"],
  // Reapertura: NUNCA el motivo ni el correo del contador (quedan en FiscalYearReopening).
  "fiscal_year.reopen": ["endDate", "reopeningId"],
  "fiscal_year.reopen_notice": ["reopeningId", "status", "attempt"],
  "fiscal_year.opening_save": ["ledger", "lines", "number", "replaced", "createdFichas"],
  "account_rule.save": ["category", "activityPrefix", "field", "accountCode"],
  "account_rule.delete": ["category", "activityPrefix", "field"],
  // Sin CBU/CVU, importes, descripciones ni nombres: sólo formato, fechas y conteos.
  "bank.invoice_payment": ["count", "kind", "scope", "total"],
  "bank.workbook": ["count", "kind"],
  "bank.account_save": ["format", "kind", "chartAccountCode", "created"],
  "bank.statement_import": ["format", "dateFrom", "dateTo", "movements", "inserted"],
  "bank.movement_assign": ["target", "accountCode", "remember", "rematched"],
  "bank.movement_bulk_assign": ["action", "target", "count", "remember", "rematched"],
  "bank.entry_generate": ["year", "month", "number", "replaced", "movements", "pending", "idcbPercent"],
  // Sin importes, CUIT, documento ni nombre de la contraparte.
  "invoice.move_period": ["fromPeriodId", "toPeriodId", "voucherCode", "pointOfSale", "number", "source"],
  // SÓLO el código de resultado. NUNCA el CUIT consultado, la respuesta de ARCA, tokens ni credenciales.
  "arca.cuit_lookup": ["result"],
  // Corrección de retenciones/percepciones. `typeBefore` sale de la fila
  // BLOQUEADA (puede ser un tipo histórico fuera del catálogo: se conserva
  // saneado); `typeAfter`, de lo validado por el servidor. changedFields: ver
  // TAXRECORD_CHANGED_FIELDS. NUNCA importe, descripción ni fecha.
  "taxrecord.update": ["periodId", "typeBefore", "typeAfter", "changedFields"],
  "taxrecord.delete": ["periodId", "type"],
  "eecc.corporate_save": ["jurisdiction", "legalForm"],
  "eecc.record_create": ["kind", "recordId"],
  "eecc.record_update": ["kind", "recordId"],
  "eecc.record_delete": ["kind", "recordId"],
  "eecc.chart_attributes_save": ["accounts"],
  "eecc.chart_attributes_suggest": ["applied"],
  "eecc.fiscal_year_save": ["number", "entitySize", "auditorId"],
  "eecc.auditor_create": [],
  "eecc.auditor_update": ["active"],
  // Índices FACPCE (serie única del sistema): targetType "FacpceIndexImport" o "FacpceIndex".
  "eecc.index_import": ["added", "discrepancies"],
  "eecc.index_revision_accept": ["month"],
  // Ajuste por inflación (targetType "FiscalYear"). NUNCA importes ni la justificación.
  "eecc.axi_compute": ["blocked", "withinTolerance"],
  "eecc.axi_tolerance": [],
  "eecc.axi_justify": [],
  "eecc.axi_post": ["number", "replaced"],
  "eecc.axi_unpost": [],
  // Bienes de uso e intangibles (targetType "FixedAsset" o "FiscalYear"). NUNCA importes ni descripciones.
  "eecc.fixed_asset_create": ["annex"],
  "eecc.fixed_asset_update": ["annex"],
  "eecc.fixed_asset_delete": [],
  "eecc.depreciation_compute": ["blocked"],
  "eecc.depreciation_post": ["number", "replaced"],
  "eecc.depreciation_unpost": [],
  // Inventario al cierre (targetType "FiscalYear"). NUNCA importes, artículos ni nombres de archivo.
  "eecc.inventory_import": ["items"],
  "eecc.inventory_clear": [],
  "eecc.inventory_compute": ["blocked"],
  "eecc.inventory_post": ["number", "replaced"],
  "eecc.inventory_unpost": [],
  // Correcciones del auditor (targetType "FiscalYear"). NUNCA importes, cuentas ni motivos.
  "eecc.adjustment_propose": ["number"],
  "eecc.adjustment_accept": ["number", "entry"],
  "eecc.adjustment_reject": ["number"],
  "eecc.adjustment_reopen": ["number"],
  "eecc.adjustment_delete": ["number"],
  "eecc.investment_import": ["items"],
  "eecc.investment_clear": [],
  "eecc.investment_compute": ["blocked"],
  "eecc.investment_post": ["number", "replaced"],
  "eecc.investment_unpost": [],
  "eecc.comparative_import": ["lines"],
  "eecc.comparative_save": ["lines"],
  "eecc.comparative_confirm": [],
  "eecc.comparative_delete": [],
  "eecc.entry_class": ["purpose", "category"],
  "eecc.note_text": ["noteKey", "restored"],
  "eecc.memoria_save": ["fields"],
  "eecc.memoria_approve": ["approvedOn", "revoked"],
  "eecc.audit_report_save": ["fields"],
  "eecc.audit_report_date": ["reportDate", "opinion", "revoked"],
  "eecc.pre_close": ["code", "state"],
  "eecc.review": ["revoked"],
  "eecc.issue": ["version", "pdfSha256", "revoked"],
  // Usuarios del estudio. targetType "OrganizationInvitation" o "Membership";
  // el actor es quien hace la acción (en la aceptación, la persona invitada).
  // NUNCA correo, nombre, ids de clientes ni datos de la sesión.
  "member.invite": ["role", "clientScope", "clientCount", "modules"],
  "member.invite_resend": [],
  "member.invite_revoke": [],
  "member.invite_accept": ["membershipId", "role"],
  "member.permissions_change": [
    "changedFields",
    "roleBefore",
    "roleAfter",
    "clientScopeBefore",
    "clientScopeAfter",
    "clientCount",
    "modules",
  ],
  "member.disable": ["role"],
  "member.enable": ["role"],
  "member.add": [],
  "member.remove": [],
  "member.role_change": [],
  "org.config_change": [],
};

const SECRET_RE =
  /(password|secret|token|api[_-]?key|authorization|cookie|bearer\s|eyJ[A-Za-z0-9_-]{10,}\.|postgres(?:ql)?:\/\/)/i;

const MAX_STRING = 256;
const MAX_JSON_BYTES = 2048;

type Scalar = string | number | boolean | null;

function sanitizeScalar(value: unknown): Scalar | undefined {
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    if (SECRET_RE.test(value)) return undefined;
    return value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
  }
  // undefined, objetos, arrays, funciones, symbol, bigint -> se descartan
  return undefined;
}

/** Campos de un TaxRecord que puede nombrar `changedFields`, en su orden canónico. */
const TAXRECORD_CHANGED_FIELDS = ["date", "type", "amount", "description", "f2051Detail"] as const;

/**
 * `changedFields` de `taxrecord.update`: SÓLO un array de nombres de
 * TAXRECORD_CHANGED_FIELDS. Se descartan los elementos ajenos (otros nombres,
 * vacíos, no-string) y los duplicados; el resultado sale en el orden canónico
 * y separado por comas, como el `changedFields` de las demás acciones. Si no
 * es un array o no queda ningún nombre válido, la clave se omite. Ningún texto
 * del llamador llega a la salida: sólo los nombres fijos de la lista.
 */
function taxRecordChangedFields(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  const names = TAXRECORD_CHANGED_FIELDS.filter((f) => value.includes(f));
  return names.length > 0 ? names.join(",") : undefined;
}

/**
 * Normalizadores por acción y clave que reemplazan a `sanitizeScalar`. Sólo
 * para las claves listadas; el resto de las acciones no cambia.
 */
/** Resultados de `arca.cuit_lookup`: códigos fijos, nunca texto de ARCA. */
export const ARCA_LOOKUP_AUDIT_RESULTS = [
  "STARTED",
  "FOUND",
  "NOT_FOUND",
  "RETRY_LATER",
  "ERROR_TIMEOUT",
  "ERROR_UNAVAILABLE",
  "ERROR_AUTH",
  "ERROR_INVALID_RESPONSE",
  "ERROR_STORE_UNAVAILABLE",
  "NOT_CONFIGURED",
  "INVALID_CUIT",
] as const;

const METADATA_NORMALIZERS: Partial<Record<AuditAction, Readonly<Record<string, (value: unknown) => Scalar | undefined>>>> = {
  "taxrecord.update": { changedFields: taxRecordChangedFields },
  "arca.cuit_lookup": {
    result: (value) => (typeof value === "string" && (ARCA_LOOKUP_AUDIT_RESULTS as readonly string[]).includes(value) ? value : undefined),
  },
};

/**
 * Devuelve un objeto plano y seguro con SÓLO las claves de la allow-list de
 * `action` cuyos valores sean escalares no sensibles. Salida mínima: `{}`.
 */
export function sanitizeAuditMetadata(action: string, input: unknown): Prisma.InputJsonObject {
  const allow = (METADATA_ALLOW as Record<string, readonly string[] | undefined>)[action] ?? [];
  const normalizers = (METADATA_NORMALIZERS as Record<string, Readonly<Record<string, (value: unknown) => Scalar | undefined>> | undefined>)[action];
  const out: Record<string, Scalar> = {};
  if (allow.length > 0 && input !== null && typeof input === "object" && !Array.isArray(input)) {
    const src = input as Record<string, unknown>;
    for (const key of allow) {
      const normalize = normalizers && Object.hasOwn(normalizers, key) ? normalizers[key] : sanitizeScalar;
      const v = normalize(src[key]);
      if (v !== undefined) out[key] = v;
    }
  }
  // Tope de tamaño total (defensa; con claves escalares no debería alcanzarse).
  if (JSON.stringify(out).length > MAX_JSON_BYTES) return {};
  return out;
}

// ── recordAudit ───────────────────────────────────────────────────────────

interface AuditLogCreateData {
  organizationId: string;
  actorProfileId: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata: Prisma.InputJsonValue;
}

/** Cliente de transacción mínimo que necesita `recordAudit` (inyectable). */
export interface AuditTxClient {
  auditLog: {
    create(args: { data: AuditLogCreateData }): Promise<unknown>;
  };
}

export interface RecordAuditInput {
  organizationId: string;
  actorProfileId: string;
  action: AuditAction;
  targetType: string;
  targetId: string;
  metadata: unknown;
}

/**
 * Inserta una fila de auditoría dentro de la transacción `tx`. Rechaza acciones
 * fuera de `AUDIT_ACTIONS` (defensa en profundidad, además del tipo).
 */
export async function recordAudit(tx: AuditTxClient, input: RecordAuditInput): Promise<void> {
  if (!(AUDIT_ACTIONS as readonly string[]).includes(input.action)) {
    throw new Error(`acción de auditoría no permitida: ${String(input.action)}`);
  }
  await tx.auditLog.create({
    data: {
      organizationId: input.organizationId,
      actorProfileId: input.actorProfileId,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      metadata: sanitizeAuditMetadata(input.action, input.metadata),
    },
  });
}

-- Contabilidad (13/12/2026): asientos manuales y bloqueo del ejercicio cerrado.
-- · Nuevo tipo de asiento MANUAL (lo carga el contador en el libro diario).
-- · Estados del ejercicio acotados a OPEN → CLOSING → CLOSED → ISSUED
--   (especificación EECC 2.4). Un ejercicio CLOSED o ISSUED bloquea los asientos
--   de sus fechas; se cierra cuando ya existe el ejercicio siguiente.
-- Aditiva: amplía un CHECK y agrega otro. No modifica datos existentes (hoy todos
-- los ejercicios están en OPEN; el CHECK lo verifica al crearse).

ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK', 'CARD_STATEMENT', 'OPENING', 'AXI', 'DEPRECIATION', 'INVENTORY', 'INVESTMENT', 'MANUAL'));

ALTER TABLE "FiscalYear" ADD CONSTRAINT "FiscalYear_status_check" CHECK ("status" IN ('OPEN', 'CLOSING', 'CLOSED', 'ISSUED'));

-- Pagos y conciliación (fase 2): asientos mensuales del libro de compras y del
-- libro de ventas por contraparte (saldo de Proveedores / Deudores por ficha).
-- Aditiva: sólo amplía los tipos de asiento admitidos.
ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK'));

-- Contabilidad (15/12/2026): tipos de asiento después de unir EECC E4b con main.
-- La 20261213232431_journal_manual_entries agregó MANUAL y la 20261215140000_invoice_payments
-- (main) volvió a definir la restricción con CASH_INVOICE pero sin MANUAL. Ésta deja los dos.
-- Aditiva: sólo amplía el CHECK; no modifica filas.
ALTER TABLE "JournalEntry" DROP CONSTRAINT "JournalEntry_kind_check";
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_kind_check" CHECK ("kind" IN ('CASH_INVOICE', 'VAT_POSITION', 'IIBB_POSITION', 'TAX_PAYMENT', 'PAYROLL_F931', 'UNION_SLIP', 'UNION_PAYMENT', 'BANK_STATEMENT', 'PURCHASES_BOOK', 'SALES_BOOK', 'CARD_STATEMENT', 'OPENING', 'AXI', 'DEPRECIATION', 'INVENTORY', 'INVESTMENT', 'MANUAL'));

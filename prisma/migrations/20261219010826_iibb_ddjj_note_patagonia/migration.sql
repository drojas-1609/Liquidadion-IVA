-- Observación sobre la DDJJ de IIBB presentada: diferencias con la liquidación
-- del sistema y su causa. El asiento del período se registra sobre lo presentado.
ALTER TABLE "PeriodIibbPosition" ADD COLUMN     "filedNote" VARCHAR(1000);

-- Banco Patagonia («Movimientos de Cuenta» de la banca electrónica).
-- Ampliar la lista de formatos en una sola operación atómica.
ALTER TABLE "FinancialAccount"
    DROP CONSTRAINT "FinancialAccount_format_check",
    ADD CONSTRAINT "FinancialAccount_format_check" CHECK ("format" IN (
        'BNA', 'GALICIA', 'SANTANDER', 'MERCADOPAGO',
        'CARD_SANTANDER', 'CARD_GALICIA', 'CARD_BNA_MC', 'CARD_BNA_VISA',
        'CARD_BH_VISA', 'CARD_MP', 'HIPOTECARIO', 'SANTA_CRUZ', 'PATAGONIA'
    ));

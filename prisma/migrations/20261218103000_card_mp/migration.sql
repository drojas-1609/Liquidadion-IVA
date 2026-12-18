-- Ampliar la lista de formatos en una sola operación atómica.
ALTER TABLE "FinancialAccount"
    DROP CONSTRAINT "FinancialAccount_format_check",
    ADD CONSTRAINT "FinancialAccount_format_check" CHECK ("format" IN (
        'BNA', 'GALICIA', 'SANTANDER', 'MERCADOPAGO',
        'CARD_SANTANDER', 'CARD_GALICIA', 'CARD_BNA_MC', 'CARD_BNA_VISA',
        'CARD_BH_VISA', 'CARD_MP', 'HIPOTECARIO', 'SANTA_CRUZ'
    ));

-- Ficha completa de proveedores y clientes (dirección, jurisdicción, contacto,
-- vencimiento, cuenta contrapartida y datos de percepción/retenciones).
-- Aditiva: columnas nuevas, todas opcionales. No modifica datos existentes.
ALTER TABLE "ClientCounterparty" ADD COLUMN "category" VARCHAR(10);
ALTER TABLE "ClientCounterparty" ADD COLUMN "address" VARCHAR(200);
ALTER TABLE "ClientCounterparty" ADD COLUMN "province" VARCHAR(3);
ALTER TABLE "ClientCounterparty" ADD COLUMN "locality" VARCHAR(100);
ALTER TABLE "ClientCounterparty" ADD COLUMN "phone" VARCHAR(50);
ALTER TABLE "ClientCounterparty" ADD COLUMN "email" VARCHAR(200);
ALTER TABLE "ClientCounterparty" ADD COLUMN "dueDays" INTEGER;
ALTER TABLE "ClientCounterparty" ADD COLUMN "contraAccountCode" VARCHAR(20);
ALTER TABLE "ClientCounterparty" ADD COLUMN "withholdings" JSONB;
ALTER TABLE "ClientCounterparty" ADD CONSTRAINT "ClientCounterparty_category_check" CHECK ("category" IS NULL OR "category" IN ('SALES', 'PURCHASES'));
ALTER TABLE "ClientCounterparty" ADD CONSTRAINT "ClientCounterparty_province_check" CHECK ("province" IS NULL OR "province" ~ '^9(0[1-9]|1[0-9]|2[0-4])$');
ALTER TABLE "ClientCounterparty" ADD CONSTRAINT "ClientCounterparty_dueDays_check" CHECK ("dueDays" IS NULL OR ("dueDays" >= 0 AND "dueDays" <= 365));

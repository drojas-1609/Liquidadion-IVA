-- Reducción del saldo técnico de IVA (Ley 27.618, art. 12): primer año, confirmado en la ficha. NULL = no aplica.
ALTER TABLE "Client" ADD COLUMN "vatReductionFirstYear" INTEGER;
ALTER TABLE "Client" ADD CONSTRAINT "Client_vatReductionFirstYear_check" CHECK ("vatReductionFirstYear" IS NULL OR "vatReductionFirstYear" BETWEEN 2022 AND 2100);

-- Importar el plan de cuentas de otro estudio o sistema (30/11/2026): los
-- códigos se renumeran a la estructura de la app y cada cuenta guarda su código
-- en el sistema anterior (visible en el plan y en las exportaciones; sirve para
-- importar saldos o asientos con esos códigos).
-- Aditiva: una columna nullable y un índice. No modifica datos existentes.
ALTER TABLE "ChartAccount" ADD COLUMN "legacyCode" VARCHAR(40);
ALTER TABLE "ChartAccount" ADD CONSTRAINT "ChartAccount_legacyCode_check" CHECK ("legacyCode" IS NULL OR length(btrim("legacyCode")) BETWEEN 1 AND 40);
CREATE INDEX "ChartAccount_clientId_legacyCode_idx" ON "ChartAccount"("clientId", "legacyCode");

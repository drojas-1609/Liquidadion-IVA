-- Fichas automáticas: al importar compras y ventas se crea la ficha de cada CUIT
-- nuevo y sus actividades se completan desde el padrón de ARCA (de a tandas, por
-- el cupo de consultas). Si una ficha existente cambia de actividad en ARCA, el
-- cambio queda como aviso hasta que se marca como visto (y en la auditoría).
-- Aditiva: columnas nullable, CHECK e índice nuevos. No modifica datos existentes.
ALTER TABLE "ClientCounterparty" ADD COLUMN "origin" VARCHAR(10);
ALTER TABLE "ClientCounterparty" ADD COLUMN "arcaStatus" VARCHAR(12);
ALTER TABLE "ClientCounterparty" ADD COLUMN "arcaCheckedAt" TIMESTAMP(3);
ALTER TABLE "ClientCounterparty" ADD COLUMN "arcaChange" JSONB;

ALTER TABLE "ClientCounterparty" ADD CONSTRAINT "ClientCounterparty_origin_check" CHECK ("origin" IS NULL OR "origin" IN ('MANUAL', 'IMPORT'));
ALTER TABLE "ClientCounterparty" ADD CONSTRAINT "ClientCounterparty_arcaStatus_check" CHECK ("arcaStatus" IS NULL OR "arcaStatus" IN ('PENDING', 'OK', 'NOT_FOUND', 'ERROR'));

CREATE INDEX "ClientCounterparty_clientId_arcaStatus_idx" ON "ClientCounterparty"("clientId", "arcaStatus");

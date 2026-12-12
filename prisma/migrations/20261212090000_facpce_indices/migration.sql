-- EECC · Etapa E2a (11/12/2026): índices FACPCE para la reexpresión en moneda
-- de cierre (Res. JG FACPCE 539/18, «IPC nacional empalme IPIM»). Serie única
-- del sistema, cargada sólo desde la planilla oficial de FACPCE por la tarea
-- diaria o el botón de Configuración (lib/eecc/facpce-index*.ts).
-- Aditiva: dos tablas nuevas. No modifica datos existentes.

-- CreateTable
CREATE TABLE "FacpceIndex" (
    "month" VARCHAR(7) NOT NULL,
    "value" DECIMAL(30,16) NOT NULL,
    "importId" TEXT NOT NULL,
    "previousValue" DECIMAL(30,16),
    "revisedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FacpceIndex_pkey" PRIMARY KEY ("month")
);

-- CreateTable
CREATE TABLE "FacpceIndexImport" (
    "id" TEXT NOT NULL,
    "trigger" VARCHAR(10) NOT NULL,
    "actorProfileId" UUID,
    "status" VARCHAR(10) NOT NULL,
    "sourceUrl" VARCHAR(300),
    "sha256" VARCHAR(64),
    "lastMonth" VARCHAR(7),
    "added" INTEGER NOT NULL DEFAULT 0,
    "discrepancies" JSONB,
    "pendingMonth" VARCHAR(7),
    "nextPublication" DATE,
    "errorCode" VARCHAR(20),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FacpceIndexImport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FacpceIndex_importId_idx" ON "FacpceIndex"("importId");

-- CreateIndex
CREATE INDEX "FacpceIndexImport_createdAt_idx" ON "FacpceIndexImport"("createdAt");

-- AddForeignKey
ALTER TABLE "FacpceIndex" ADD CONSTRAINT "FacpceIndex_importId_fkey" FOREIGN KEY ("importId") REFERENCES "FacpceIndexImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Valores admitidos.
ALTER TABLE "FacpceIndex" ADD CONSTRAINT "FacpceIndex_values_check" CHECK (
    "month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "value" > 0 AND ("previousValue" IS NULL OR "previousValue" > 0)
    AND (("previousValue" IS NULL) = ("revisedAt" IS NULL))
);
ALTER TABLE "FacpceIndexImport" ADD CONSTRAINT "FacpceIndexImport_values_check" CHECK (
    "trigger" IN ('SCHEDULED','MANUAL') AND "status" IN ('OK','FAILED') AND "added" >= 0
    AND ("lastMonth" IS NULL OR "lastMonth" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
    AND ("pendingMonth" IS NULL OR "pendingMonth" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
    AND ("sha256" IS NULL OR "sha256" ~ '^[0-9a-f]{64}$')
    AND ("sourceUrl" IS NULL OR "sourceUrl" LIKE 'https://www.facpce.org.ar/%')
    AND (("status" = 'FAILED') = ("errorCode" IS NOT NULL))
    AND (("trigger" = 'MANUAL') = ("actorProfileId" IS NOT NULL))
);

-- Tablas sólo del servidor (Prisma, rol propietario): RLS sin políticas.
ALTER TABLE "FacpceIndex" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FacpceIndexImport" ENABLE ROW LEVEL SECURITY;

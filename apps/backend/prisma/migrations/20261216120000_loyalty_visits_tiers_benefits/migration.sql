-- CreateEnum
CREATE TYPE "BenefitStatus" AS ENUM ('AVAILABLE', 'REDEEMED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PurchaseCodeSource" AS ENUM ('TICKET', 'INVOICE', 'POS');

-- CreateEnum
CREATE TYPE "PhysicalCardStatus" AS ENUM ('UNASSIGNED', 'ACTIVE', 'BLOCKED');

-- AlterTable
ALTER TABLE "clients" ADD COLUMN     "dniLast4" TEXT;

-- AlterTable
ALTER TABLE "loyalty_rules" ADD COLUMN     "benefitValidityDays" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "lowDemandMaxOccupancyPct" INTEGER NOT NULL DEFAULT 40,
ADD COLUMN     "purchaseCodeValidityDays" INTEGER NOT NULL DEFAULT 7;

-- AlterTable
ALTER TABLE "rewards" ADD COLUMN     "allowedWeekdays" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
ADD COLUMN     "everyNVisits" INTEGER,
ADD COLUMN     "lowDemandOnly" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "standaloneValue" DECIMAL(10,2),
ADD COLUMN     "tierId" TEXT,
ADD COLUMN     "validityDays" INTEGER;

-- AlterTable
ALTER TABLE "visits" ADD COLUMN     "visitDay" TEXT;

-- CreateTable
CREATE TABLE "tiers" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "minVisits" INTEGER NOT NULL,
    "description" TEXT,
    "color" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_benefits" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "rewardId" TEXT NOT NULL,
    "status" "BenefitStatus" NOT NULL DEFAULT 'AVAILABLE',
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "grantVisitId" TEXT,
    "standaloneValueAtGrant" DECIMAL(10,2),
    "costAtGrant" DECIMAL(10,2),
    "redeemedAt" TIMESTAMP(3),
    "redemptionId" TEXT,
    "showtimeId" TEXT,
    "complexId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_benefits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_codes" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "source" "PurchaseCodeSource" NOT NULL,
    "complexId" TEXT NOT NULL,
    "ticketId" TEXT,
    "invoiceNumber" TEXT,
    "amount" DECIMAL(10,2),
    "createdById" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "clientId" TEXT,
    "visitId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "physical_cards" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nfcUid" TEXT,
    "clientId" TEXT,
    "status" "PhysicalCardStatus" NOT NULL DEFAULT 'UNASSIGNED',
    "assignedAt" TIMESTAMP(3),
    "blockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "physical_cards_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tiers_minVisits_key" ON "tiers"("minVisits");

-- CreateIndex
CREATE UNIQUE INDEX "client_benefits_redemptionId_key" ON "client_benefits"("redemptionId");

-- CreateIndex
CREATE INDEX "client_benefits_status_expiresAt_idx" ON "client_benefits"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "client_benefits_clientId_status_idx" ON "client_benefits"("clientId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_codes_code_key" ON "purchase_codes"("code");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_codes_ticketId_key" ON "purchase_codes"("ticketId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_codes_visitId_key" ON "purchase_codes"("visitId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_codes_complexId_invoiceNumber_key" ON "purchase_codes"("complexId", "invoiceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "physical_cards_code_key" ON "physical_cards"("code");

-- CreateIndex
CREATE UNIQUE INDEX "physical_cards_nfcUid_key" ON "physical_cards"("nfcUid");

-- CreateIndex
CREATE INDEX "physical_cards_clientId_idx" ON "physical_cards"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "visits_clientId_visitDay_key" ON "visits"("clientId", "visitDay");

-- AddForeignKey
ALTER TABLE "rewards" ADD CONSTRAINT "rewards_tierId_fkey" FOREIGN KEY ("tierId") REFERENCES "tiers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_benefits" ADD CONSTRAINT "client_benefits_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_benefits" ADD CONSTRAINT "client_benefits_rewardId_fkey" FOREIGN KEY ("rewardId") REFERENCES "rewards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_benefits" ADD CONSTRAINT "client_benefits_grantVisitId_fkey" FOREIGN KEY ("grantVisitId") REFERENCES "visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_benefits" ADD CONSTRAINT "client_benefits_redemptionId_fkey" FOREIGN KEY ("redemptionId") REFERENCES "redemptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_codes" ADD CONSTRAINT "purchase_codes_complexId_fkey" FOREIGN KEY ("complexId") REFERENCES "complexes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_codes" ADD CONSTRAINT "purchase_codes_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_codes" ADD CONSTRAINT "purchase_codes_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_codes" ADD CONSTRAINT "purchase_codes_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physical_cards" ADD CONSTRAINT "physical_cards_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ─── Migración de datos al modelo "visitas → nivel → beneficios que vencen" ───

-- 1) Los "sellos" pasan a significar visitas acumuladas de por vida (ya no se descuentan
--    al canjear). Se recalculan a partir de las visitas reales registradas.
UPDATE "clients" c
SET "stamps" = COALESCE((SELECT COUNT(*) FROM "visits" v WHERE v."clientId" = c."id"), 0);

-- 2) Se apagan los puntos por gasto (el pasivo en dinero que se quiere evitar).
UPDATE "loyalty_rules" SET "pointsPerCurrency" = 0;

-- 3) Los premios por sellos pasan a otorgarse "cada N visitas"; los premios por puntos se desactivan.
UPDATE "rewards" SET "everyNVisits" = "stampsCost" WHERE "stampsCost" IS NOT NULL;
UPDATE "rewards" SET "isActive" = false WHERE "stampsCost" IS NULL AND "pointsCost" IS NOT NULL;

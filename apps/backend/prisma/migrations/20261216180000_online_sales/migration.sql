-- CreateEnum
CREATE TYPE "OnlineOrderStatus" AS ENUM ('PENDING_PAYMENT', 'PAID', 'EXPIRED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED', 'NEEDS_REVIEW');

-- AlterTable
ALTER TABLE "tickets" ADD COLUMN     "onlineOrderId" TEXT;

-- CreateTable
CREATE TABLE "online_orders" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "showtimeId" TEXT NOT NULL,
    "complexId" TEXT NOT NULL,
    "status" "OnlineOrderStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
    "seatIds" TEXT[],
    "quantity" INTEGER NOT NULL,
    "unitPrice" DECIMAL(10,2) NOT NULL,
    "discountPerSeat" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(10,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "customerEmail" TEXT NOT NULL,
    "customerPhone" TEXT NOT NULL,
    "clientId" TEXT,
    "accessTokenHash" TEXT NOT NULL,
    "queueEntryId" TEXT,
    "paymentIntentId" TEXT,
    "intentToken" TEXT,
    "paymentStatus" TEXT,
    "lastPaymentError" TEXT,
    "authorizationCode" TEXT,
    "n1coOrderId" TEXT,
    "refundId" TEXT,
    "refundReason" TEXT,
    "refundedAt" TIMESTAMP(3),
    "refundedById" TEXT,
    "reviewReason" TEXT,
    "ipHash" TEXT,
    "acceptedRiskAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "online_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "queue_states" (
    "showtimeId" TEXT NOT NULL,
    "issued" INTEGER NOT NULL DEFAULT 0,
    "serving" INTEGER NOT NULL DEFAULT 0,
    "lastAdvancedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "queue_states_pkey" PRIMARY KEY ("showtimeId")
);

-- CreateTable
CREATE TABLE "queue_entries" (
    "id" TEXT NOT NULL,
    "showtimeId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "ipHash" TEXT,
    "admittedAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "queue_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_webhook_events" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'n1co',
    "type" TEXT NOT NULL,
    "paymentIntentId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "payment_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "online_orders_code_key" ON "online_orders"("code");

-- CreateIndex
CREATE UNIQUE INDEX "online_orders_accessTokenHash_key" ON "online_orders"("accessTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "online_orders_queueEntryId_key" ON "online_orders"("queueEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "online_orders_paymentIntentId_key" ON "online_orders"("paymentIntentId");

-- CreateIndex
CREATE INDEX "online_orders_showtimeId_status_idx" ON "online_orders"("showtimeId", "status");

-- CreateIndex
CREATE INDEX "online_orders_status_expiresAt_idx" ON "online_orders"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "online_orders_customerEmail_idx" ON "online_orders"("customerEmail");

-- CreateIndex
CREATE INDEX "online_orders_customerPhone_idx" ON "online_orders"("customerPhone");

-- CreateIndex
CREATE INDEX "online_orders_createdAt_idx" ON "online_orders"("createdAt");

-- CreateIndex
CREATE INDEX "queue_entries_showtimeId_admittedAt_idx" ON "queue_entries"("showtimeId", "admittedAt");

-- CreateIndex
CREATE INDEX "queue_entries_showtimeId_ipHash_createdAt_idx" ON "queue_entries"("showtimeId", "ipHash", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "queue_entries_showtimeId_number_key" ON "queue_entries"("showtimeId", "number");

-- CreateIndex
CREATE INDEX "payment_webhook_events_paymentIntentId_idx" ON "payment_webhook_events"("paymentIntentId");

-- CreateIndex
CREATE INDEX "tickets_onlineOrderId_idx" ON "tickets"("onlineOrderId");

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_onlineOrderId_fkey" FOREIGN KEY ("onlineOrderId") REFERENCES "online_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_showtimeId_fkey" FOREIGN KEY ("showtimeId") REFERENCES "showtimes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_complexId_fkey" FOREIGN KEY ("complexId") REFERENCES "complexes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('CUSTOMER', 'ORGANIZER');

-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "PromotionScope" AS ENUM ('PER_SEAT', 'BOOKING');

-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('HELD', 'EXPIRED', 'PAID', 'PARTIALLY_REFUNDED', 'CANCELLED', 'PAYMENT_FAILED', 'LATE_PAYMENT_REFUND_REQUIRED', 'AMOUNT_MISMATCH');

-- CreateEnum
CREATE TYPE "BookingSeatStatus" AS ENUM ('HELD', 'EXPIRED', 'PAID', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WebhookVerificationStatus" AS ENUM ('VALID', 'INVALID_SIGNATURE', 'STALE_TIMESTAMP', 'MALFORMED');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('ACTIVE', 'VOID');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'CUSTOMER',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "venues" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Dhaka',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "venues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "events" (
    "id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "organizer_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "starts_at" TIMESTAMPTZ NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Dhaka',
    "max_seats_per_booking" INTEGER NOT NULL,
    "hold_duration_seconds" INTEGER NOT NULL,
    "current_seq" INTEGER NOT NULL DEFAULT 0,
    "status" "EventStatus" NOT NULL DEFAULT 'PUBLISHED',
    "is_test_event" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_pricing_configs" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "subunits_per_unit" INTEGER NOT NULL DEFAULT 100,
    "service_fee_bps" INTEGER NOT NULL,
    "service_fee_min_poisha" INTEGER NOT NULL,
    "service_fee_max_poisha" INTEGER NOT NULL,
    "vat_bps" INTEGER NOT NULL,
    "payable_rounding_unit_poisha" INTEGER NOT NULL DEFAULT 100,
    "refund_tiers_json" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "event_pricing_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotions" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scope" "PromotionScope" NOT NULL,
    "percentage_bps" INTEGER NOT NULL,
    "applicable_section_codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "min_seats" INTEGER,
    "min_subtotal_poisha" INTEGER,
    "max_discount_poisha" INTEGER,
    "coupon_code" TEXT,
    "valid_from" TIMESTAMPTZ,
    "valid_until" TIMESTAMPTZ,
    "tie_break_priority" INTEGER NOT NULL DEFAULT 100,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_sections" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price_poisha" INTEGER NOT NULL,
    "display_order" INTEGER NOT NULL,

    CONSTRAINT "event_sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_rows" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "row_label" TEXT NOT NULL,
    "seat_count" INTEGER NOT NULL,
    "display_order" INTEGER NOT NULL,

    CONSTRAINT "event_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seats" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "row_id" UUID NOT NULL,
    "seat_code" TEXT NOT NULL,
    "seat_number" INTEGER NOT NULL,
    "display_order" INTEGER NOT NULL,

    CONSTRAINT "seats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bookings" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "customer_email" TEXT NOT NULL,
    "payment_ref" TEXT NOT NULL,
    "status" "BookingStatus" NOT NULL,
    "coupon_code" TEXT,
    "priced_at" TIMESTAMPTZ NOT NULL,
    "hold_expires_at" TIMESTAMPTZ NOT NULL,
    "paid_at" TIMESTAMPTZ,
    "cancelled_at" TIMESTAMPTZ,
    "seat_count" INTEGER NOT NULL,
    "gross_poisha" INTEGER NOT NULL,
    "early_bird_discount_poisha" INTEGER NOT NULL,
    "subtotal_poisha" INTEGER NOT NULL,
    "booking_discount_code" TEXT,
    "booking_discount_poisha" INTEGER NOT NULL,
    "service_fee_poisha" INTEGER NOT NULL,
    "vat_poisha" INTEGER NOT NULL,
    "payable_poisha" INTEGER NOT NULL,
    "payable_bdt" INTEGER NOT NULL,
    "total_refunded_poisha" INTEGER NOT NULL DEFAULT 0,
    "failure_reason" TEXT,
    "pricing_snapshot" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_seats" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "row_id" UUID NOT NULL,
    "seat_id" UUID NOT NULL,
    "seat_code" TEXT NOT NULL,
    "status" "BookingSeatStatus" NOT NULL,
    "unit_gross_poisha" INTEGER NOT NULL,
    "early_bird_discount_poisha" INTEGER NOT NULL,
    "post_early_bird_poisha" INTEGER NOT NULL,
    "booking_discount_share_poisha" INTEGER NOT NULL,
    "net_price_poisha" INTEGER NOT NULL,
    "refund_poisha" INTEGER NOT NULL DEFAULT 0,
    "refund_rate_bps" INTEGER,
    "cancelled_at" TIMESTAMPTZ,
    "released_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_seats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tickets" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "booking_seat_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "seat_id" UUID NOT NULL,
    "ticket_code" TEXT NOT NULL,
    "status" "TicketStatus" NOT NULL DEFAULT 'ACTIVE',
    "issued_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ,

    CONSTRAINT "tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "status_code" INTEGER NOT NULL,
    "response_body" JSONB NOT NULL,
    "booking_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL,
    "provider_event_id" TEXT,
    "event_type" TEXT,
    "payment_ref" TEXT,
    "amount_bdt" INTEGER,
    "timestamp_header" TEXT,
    "signature_header" TEXT,
    "raw_body" TEXT NOT NULL,
    "verification_status" "WebhookVerificationStatus" NOT NULL,
    "processing_outcome" TEXT NOT NULL,
    "rejection_reason" TEXT,
    "is_duplicate" BOOLEAN NOT NULL DEFAULT false,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_webhook_events" (
    "provider_event_id" TEXT NOT NULL,
    "first_webhook_event_id" UUID NOT NULL,
    "processed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_webhook_events_pkey" PRIMARY KEY ("provider_event_id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "aggregate_id" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_retry_at" TIMESTAMPTZ,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seat_state_events" (
    "event_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "changes" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seat_state_events_pkey" PRIMARY KEY ("event_id","seq")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "events_slug_key" ON "events"("slug");

-- CreateIndex
CREATE INDEX "events_organizer_id_idx" ON "events"("organizer_id");

-- CreateIndex
CREATE INDEX "events_status_starts_at_idx" ON "events"("status", "starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "event_pricing_configs_event_id_key" ON "event_pricing_configs"("event_id");

-- CreateIndex
CREATE INDEX "promotions_event_id_active_idx" ON "promotions"("event_id", "active");

-- CreateIndex
CREATE UNIQUE INDEX "promotions_event_id_code_key" ON "promotions"("event_id", "code");

-- CreateIndex
CREATE INDEX "event_sections_event_id_display_order_idx" ON "event_sections"("event_id", "display_order");

-- CreateIndex
CREATE UNIQUE INDEX "event_sections_event_id_code_key" ON "event_sections"("event_id", "code");

-- CreateIndex
CREATE INDEX "event_rows_event_id_section_id_display_order_idx" ON "event_rows"("event_id", "section_id", "display_order");

-- CreateIndex
CREATE UNIQUE INDEX "event_rows_event_id_row_label_key" ON "event_rows"("event_id", "row_label");

-- CreateIndex
CREATE INDEX "seats_event_id_row_id_seat_number_idx" ON "seats"("event_id", "row_id", "seat_number");

-- CreateIndex
CREATE UNIQUE INDEX "seats_event_id_seat_code_key" ON "seats"("event_id", "seat_code");

-- CreateIndex
CREATE UNIQUE INDEX "seats_row_id_seat_number_key" ON "seats"("row_id", "seat_number");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_payment_ref_key" ON "bookings"("payment_ref");

-- CreateIndex
CREATE INDEX "bookings_event_id_created_at_id_idx" ON "bookings"("event_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "bookings_event_id_status_created_at_id_idx" ON "bookings"("event_id", "status", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "bookings_event_id_paid_at_idx" ON "bookings"("event_id", "paid_at");

-- CreateIndex
CREATE INDEX "bookings_event_id_status_hold_expires_at_idx" ON "bookings"("event_id", "status", "hold_expires_at");

-- CreateIndex
CREATE INDEX "bookings_customer_id_created_at_idx" ON "bookings"("customer_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "booking_seats_booking_id_idx" ON "booking_seats"("booking_id");

-- CreateIndex
CREATE INDEX "booking_seats_event_id_section_id_status_idx" ON "booking_seats"("event_id", "section_id", "status");

-- CreateIndex
CREATE INDEX "booking_seats_event_id_row_id_status_idx" ON "booking_seats"("event_id", "row_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "tickets_booking_seat_id_key" ON "tickets"("booking_seat_id");

-- CreateIndex
CREATE UNIQUE INDEX "tickets_ticket_code_key" ON "tickets"("ticket_code");

-- CreateIndex
CREATE INDEX "tickets_booking_id_idx" ON "tickets"("booking_id");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_user_id_key_key" ON "idempotency_keys"("user_id", "key");

-- CreateIndex
CREATE INDEX "webhook_events_provider_event_id_idx" ON "webhook_events"("provider_event_id");

-- CreateIndex
CREATE INDEX "webhook_events_payment_ref_idx" ON "webhook_events"("payment_ref");

-- CreateIndex
CREATE INDEX "webhook_events_received_at_idx" ON "webhook_events"("received_at" DESC);

-- CreateIndex
CREATE INDEX "outbox_events_status_next_retry_at_created_at_idx" ON "outbox_events"("status", "next_retry_at", "created_at");

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_venue_id_fkey" FOREIGN KEY ("venue_id") REFERENCES "venues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_organizer_id_fkey" FOREIGN KEY ("organizer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_pricing_configs" ADD CONSTRAINT "event_pricing_configs_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_sections" ADD CONSTRAINT "event_sections_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_rows" ADD CONSTRAINT "event_rows_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_rows" ADD CONSTRAINT "event_rows_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "event_sections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seats" ADD CONSTRAINT "seats_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seats" ADD CONSTRAINT "seats_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "event_sections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seats" ADD CONSTRAINT "seats_row_id_fkey" FOREIGN KEY ("row_id") REFERENCES "event_rows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_seats" ADD CONSTRAINT "booking_seats_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_seats" ADD CONSTRAINT "booking_seats_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_seats" ADD CONSTRAINT "booking_seats_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "event_sections"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_seats" ADD CONSTRAINT "booking_seats_row_id_fkey" FOREIGN KEY ("row_id") REFERENCES "event_rows"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_seats" ADD CONSTRAINT "booking_seats_seat_id_fkey" FOREIGN KEY ("seat_id") REFERENCES "seats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_booking_seat_id_fkey" FOREIGN KEY ("booking_seat_id") REFERENCES "booking_seats"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_seat_id_fkey" FOREIGN KEY ("seat_id") REFERENCES "seats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seat_state_events" ADD CONSTRAINT "seat_state_events_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ============================================================
-- Raw SQL Extensions, Partial/Covering Indexes & CHECK Constraints
-- ============================================================

-- Enable trigram similarity extension for fast substring ILIKE email search (Part F)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Partial unique index: database-level guarantee against double sales (Part A, TC-05)
CREATE UNIQUE INDEX "idx_booking_seats_active_seat"
  ON "booking_seats" ("event_id", "seat_id")
  WHERE "status" IN ('HELD', 'PAID');

-- 2. Covering partial index for Report 1: Daily Revenue Index-Only Scan (Part F, TC-22)
CREATE INDEX "idx_bookings_event_paid_at_covering"
  ON "bookings" ("event_id", "paid_at")
  INCLUDE ("payable_poisha")
  WHERE "paid_at" IS NOT NULL;

-- 3. Covering partial index for Report 2: Date-ranged Refunds Index-Only Scan (Part F, TC-22)
CREATE INDEX "idx_booking_seats_event_cancelled_at"
  ON "booking_seats" ("event_id", "cancelled_at")
  INCLUDE ("section_id", "refund_poisha")
  WHERE "cancelled_at" IS NOT NULL;

-- 4. GIN trigram index for fast substring email search (Report 3, Part F)
CREATE INDEX "idx_bookings_customer_email_trgm"
  ON "bookings" USING gin ("customer_email" gin_trgm_ops);

-- 5. Domain integrity CHECK constraints (BookingStatus enum already enforces D4 states)
ALTER TABLE "events"
  ADD CONSTRAINT "chk_events_positive_limits"
    CHECK ("max_seats_per_booking" > 0 AND "hold_duration_seconds" > 0 AND "current_seq" >= 0);

ALTER TABLE "event_sections"
  ADD CONSTRAINT "chk_event_sections_non_negative_price"
    CHECK ("price_poisha" >= 0);

ALTER TABLE "event_pricing_configs"
  ADD CONSTRAINT "chk_event_pricing_configs_valid"
    CHECK (
      "service_fee_bps" >= 0
      AND "service_fee_min_poisha" >= 0
      AND "service_fee_max_poisha" >= "service_fee_min_poisha"
      AND "vat_bps" >= 0
      AND "payable_rounding_unit_poisha" > 0
      AND "subunits_per_unit" > 0
    );

ALTER TABLE "promotions"
  ADD CONSTRAINT "chk_promotions_percentage_bps"
    CHECK ("percentage_bps" >= 0 AND "percentage_bps" <= 10000);

ALTER TABLE "bookings"
  ADD CONSTRAINT "chk_bookings_payable_bdt_exact"
    CHECK ("payable_poisha" = "payable_bdt" * 100),
  ADD CONSTRAINT "chk_bookings_non_negative_amounts"
    CHECK (
      "seat_count" > 0
      AND "gross_poisha" >= 0
      AND "early_bird_discount_poisha" >= 0
      AND "subtotal_poisha" >= 0
      AND "booking_discount_poisha" >= 0
      AND "service_fee_poisha" >= 0
      AND "vat_poisha" >= 0
      AND "payable_poisha" >= 0
      AND "payable_bdt" >= 0
      AND "total_refunded_poisha" >= 0
    ),
  ADD CONSTRAINT "chk_bookings_paid_at_when_confirmed"
    CHECK ("status" NOT IN ('PAID', 'PARTIALLY_REFUNDED') OR "paid_at" IS NOT NULL);

ALTER TABLE "booking_seats"
  ADD CONSTRAINT "chk_booking_seats_non_negative_amounts"
    CHECK (
      "unit_gross_poisha" >= 0
      AND "early_bird_discount_poisha" >= 0
      AND "post_early_bird_poisha" >= 0
      AND "booking_discount_share_poisha" >= 0
      AND "net_price_poisha" >= 0
      AND "refund_poisha" >= 0
      AND ("refund_rate_bps" IS NULL OR ("refund_rate_bps" >= 0 AND "refund_rate_bps" <= 10000))
    );

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "chk_outbox_events_non_negative_attempts"
    CHECK ("attempts" >= 0);

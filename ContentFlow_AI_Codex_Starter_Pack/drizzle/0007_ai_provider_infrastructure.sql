-- ============================================================
-- Migration 0007: AI Provider Infrastructure
-- Stage 7.1.2 — Database schema only (no business logic)
-- ============================================================

-- ----------------------------------------------------------
-- 1. ai_provider_attempts
-- Physical attempt for each provider call.
-- One job may have multiple attempts.
-- ----------------------------------------------------------

CREATE TYPE "public"."ai_provider_attempt_status" AS ENUM(
  'reserved',
  'submitted',
  'succeeded',
  'rejected',
  'failed',
  'unknown',
  'cancelled'
);

CREATE TABLE "ai_provider_attempts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "job_id" uuid NOT NULL,
  "attempt_number" integer NOT NULL DEFAULT 1,
  "provider_key" varchar(64) NOT NULL,
  "provider_version" text NOT NULL,
  "model_id" varchar(128),
  "status" "ai_provider_attempt_status" NOT NULL DEFAULT 'reserved',
  "provider_operation_id" text,
  "started_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "error_code" varchar(64),
  "error_message" varchar(500),
  CONSTRAINT "ai_provider_attempts_job_id_material_processing_jobs_id_fk"
    FOREIGN KEY ("job_id") REFERENCES "public"."material_processing_jobs"("id")
    ON DELETE RESTRICT ON UPDATE no action,
  CONSTRAINT "ai_provider_attempts_attempt_number_positive"
    CHECK ("ai_provider_attempts"."attempt_number" > 0)
);

CREATE UNIQUE INDEX "ai_provider_attempts_job_attempt_unique"
  ON "ai_provider_attempts" USING btree ("job_id", "attempt_number");

CREATE INDEX "ai_provider_attempts_job_status_created"
  ON "ai_provider_attempts" USING btree ("job_id", "status", "created_at");

CREATE INDEX "ai_provider_attempts_status_created"
  ON "ai_provider_attempts" USING btree ("status", "created_at");

-- ----------------------------------------------------------
-- 2. ai_provider_budget_limits
-- Owner-configured budget caps.
-- No lazy initialization — rows are created only by explicit admin action.
-- ----------------------------------------------------------

CREATE TYPE "public"."ai_provider_budget_period_type" AS ENUM(
  'daily',
  'monthly'
);

CREATE TABLE "ai_provider_budget_limits" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "provider_key" varchar(64) NOT NULL,
  "period_type" "ai_provider_budget_period_type" NOT NULL,
  "period_start" date NOT NULL,
  "limit_amount_usd" numeric(12, 4) NOT NULL,
  "currency" varchar(3) NOT NULL DEFAULT 'USD',
  "is_active" boolean NOT NULL DEFAULT true,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ai_provider_budget_limits_period_positive"
    CHECK ("ai_provider_budget_limits"."limit_amount_usd" > 0)
);

CREATE UNIQUE INDEX "ai_provider_budget_limits_provider_period_unique"
  ON "ai_provider_budget_limits" USING btree ("provider_key", "period_type", "period_start");

CREATE INDEX "ai_provider_budget_limits_is_active_period"
  ON "ai_provider_budget_limits" USING btree ("is_active", "period_start");

-- ----------------------------------------------------------
-- 3. ai_provider_budget_reservations
-- Financial reservations under each physical attempt.
-- Each attempt gets exactly one daily + one monthly reservation.
-- No cascade delete — financial history must be preserved.
-- ----------------------------------------------------------

CREATE TYPE "public"."ai_provider_reservation_status" AS ENUM(
  'active',
  'orphaned',
  'confirmed',
  'released'
);

CREATE TABLE "ai_provider_budget_reservations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "attempt_id" uuid NOT NULL,
  "job_id" uuid NOT NULL,
  "period_type" "ai_provider_budget_period_type" NOT NULL,
  "period_start" date NOT NULL,
  "amount_usd" numeric(12, 4) NOT NULL,
  "currency" varchar(3) NOT NULL DEFAULT 'USD',
  "status" "ai_provider_reservation_status" NOT NULL DEFAULT 'active',
  "actual_cost_usd" numeric(12, 4),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ai_provider_budget_reservations_attempt_id_fk"
    FOREIGN KEY ("attempt_id") REFERENCES "public"."ai_provider_attempts"("id")
    ON DELETE RESTRICT ON UPDATE no action,
  CONSTRAINT "ai_provider_budget_reservations_job_id_fk"
    FOREIGN KEY ("job_id") REFERENCES "public"."material_processing_jobs"("id")
    ON DELETE RESTRICT ON UPDATE no action,
  CONSTRAINT "ai_provider_budget_reservations_amount_positive"
    CHECK ("ai_provider_budget_reservations"."amount_usd" > 0)
);

CREATE UNIQUE INDEX "ai_provider_budget_reservations_attempt_period_unique"
  ON "ai_provider_budget_reservations" USING btree ("attempt_id", "period_type");

CREATE INDEX "ai_provider_budget_reservations_attempt_status"
  ON "ai_provider_budget_reservations" USING btree ("attempt_id", "status");

CREATE INDEX "ai_provider_budget_reservations_status_period"
  ON "ai_provider_budget_reservations" USING btree ("status", "period_start");

-- ----------------------------------------------------------
-- 4. ai_provider_financial_events
-- Immutable append-only event log.
-- ----------------------------------------------------------

CREATE TABLE "ai_provider_financial_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "attempt_id" uuid NOT NULL,
  "event_order" integer NOT NULL,
  "event_type" varchar(64) NOT NULL,
  "operation_id" text NOT NULL,
  "amount_usd" numeric(12, 4),
  "currency" varchar(3) NOT NULL DEFAULT 'USD',
  "financial_data" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ai_provider_financial_events_attempt_id_fk"
    FOREIGN KEY ("attempt_id") REFERENCES "public"."ai_provider_attempts"("id")
    ON DELETE RESTRICT ON UPDATE no action
);

CREATE UNIQUE INDEX "ai_provider_financial_events_attempt_operation_unique"
  ON "ai_provider_financial_events" USING btree ("attempt_id", "operation_id");

CREATE UNIQUE INDEX "ai_provider_financial_events_attempt_order_unique"
  ON "ai_provider_financial_events" USING btree ("attempt_id", "event_order");

CREATE INDEX "ai_provider_financial_events_event_type_created"
  ON "ai_provider_financial_events" USING btree ("event_type", "created_at");

-- ----------------------------------------------------------
-- 5. ai_provider_reconciliations
-- Manual financial reconciliation records.
-- ----------------------------------------------------------

CREATE TYPE "public"."ai_provider_reconciliation_status" AS ENUM(
  'pending',
  'confirmed',
  'disputed'
);

CREATE TABLE "ai_provider_reconciliations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "attempt_id" uuid NOT NULL,
  "reconciliation_operation_id" text NOT NULL,
  "actual_cost_usd" numeric(12, 4),
  "currency" varchar(3) NOT NULL DEFAULT 'USD',
  "provider_billing_source" varchar(64),
  "status" "ai_provider_reconciliation_status" NOT NULL DEFAULT 'pending',
  "evidence" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ai_provider_reconciliations_attempt_id_fk"
    FOREIGN KEY ("attempt_id") REFERENCES "public"."ai_provider_attempts"("id")
    ON DELETE RESTRICT ON UPDATE no action
);

CREATE UNIQUE INDEX "ai_provider_reconciliations_attempt_operation_unique"
  ON "ai_provider_reconciliations" USING btree ("attempt_id", "reconciliation_operation_id");

CREATE INDEX "ai_provider_reconciliations_status_created"
  ON "ai_provider_reconciliations" USING btree ("status", "created_at");

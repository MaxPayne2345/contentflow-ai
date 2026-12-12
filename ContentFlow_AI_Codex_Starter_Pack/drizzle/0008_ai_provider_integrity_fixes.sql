-- ============================================================
-- Migration 0008: AI Provider Infrastructure — Integrity Fixes
-- Stage 7.1.2.1 — Database Integrity Audit
-- ============================================================

-- ----------------------------------------------------------
-- 1. Composite FK: ai_provider_budget_reservations
--
-- Problem: attempt_id and job_id are independent FKs.
-- It is possible to insert a reservation with a job_id that
-- does not match the job referenced by attempt_id.
--
-- Fix: Add composite FK (attempt_id, job_id) → ai_provider_attempts(id, job_id).
-- The ai_provider_attempts table already has a PK on (id),
-- so PostgreSQL automatically creates a unique index on (id).
-- We need a unique index on (id, job_id) to support the composite FK.
--
-- The independent job_id FK is dropped and replaced by the composite FK.
-- The job_id column is kept for query convenience.
-- ----------------------------------------------------------

-- 1a. Unique index on (id, job_id) for ai_provider_attempts
-- This is required for the composite FK target.
CREATE UNIQUE INDEX "ai_provider_attempts_id_job_unique"
  ON "ai_provider_attempts" USING btree ("id", "job_id");

-- 1b. Drop the independent job_id FK
ALTER TABLE "ai_provider_budget_reservations"
  DROP CONSTRAINT "ai_provider_budget_reservations_job_id_fk";

-- 1c. Add composite FK
ALTER TABLE "ai_provider_budget_reservations"
  ADD CONSTRAINT "ai_provider_budget_reservations_attempt_job_fk"
    FOREIGN KEY ("attempt_id", "job_id")
    REFERENCES "public"."ai_provider_attempts"("id", "job_id")
    ON DELETE RESTRICT ON UPDATE no action;

-- ----------------------------------------------------------
-- 2. Period validation CHECK constraints
--
-- Rules:
--   daily  → period_start is the UTC calendar day
--   monthly → period_start is the first day of the UTC calendar month
--
-- PostgreSQL CHECK constraints cannot call functions,
-- so we use expression-based checks:
--   daily:  period_start = date_trunc('day', period_start::date)::date  (always true for date type)
--   monthly: period_start = (period_start - EXTRACT(DAY FROM period_start)::integer + 1)::date
--
-- The daily check is trivially satisfied by the date type.
-- The monthly check ensures period_start is the first of the month.
-- ----------------------------------------------------------

-- 2a. Monthly period must be first of month
ALTER TABLE "ai_provider_budget_limits"
  ADD CONSTRAINT "ai_provider_budget_limits_monthly_first_day"
    CHECK (
      NOT (period_type = 'monthly' AND period_start != (period_start - (EXTRACT(DAY FROM period_start)::integer - 1))::date)
    );

ALTER TABLE "ai_provider_budget_reservations"
  ADD CONSTRAINT "ai_provider_budget_reservations_monthly_first_day"
    CHECK (
      NOT (period_type = 'monthly' AND period_start != (period_start - (EXTRACT(DAY FROM period_start)::integer - 1))::date)
    );

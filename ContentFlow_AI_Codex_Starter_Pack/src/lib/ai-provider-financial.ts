import { sql } from "drizzle-orm";
import {
  aiProviderAttempts,
  aiProviderBudgetLimits,
  aiProviderBudgetReservations,
  type AiProviderBudgetReservation,
  type NewAiProviderBudgetReservation,
} from "@/db/schema";
import type { Database } from "@/db/client";

// ============================================================
// Financial Error Codes
// ============================================================

export type AiProviderFinancialErrorCode =
  | "ATTEMPT_NOT_FOUND"
  | "JOB_MISMATCH"
  | "INVALID_ATTEMPT_STATUS"
  | "BUDGET_LIMIT_MISSING"
  | "BUDGET_LIMIT_INACTIVE"
  | "CURRENCY_MISMATCH"
  | "INVALID_RESERVATION_AMOUNT"
  | "BUDGET_EXCEEDED"
  | "RESERVATION_INTEGRITY_VIOLATION"
  | "RESERVATION_CONFLICT"
  | "DATABASE_TRANSACTION_FAILURE";

const SAFE_FINANCIAL_ERROR_MESSAGES: Record<AiProviderFinancialErrorCode, string> = {
  ATTEMPT_NOT_FOUND: "The provider attempt does not exist.",
  JOB_MISMATCH: "The attempt does not belong to the specified job.",
  INVALID_ATTEMPT_STATUS: "The attempt is not in a reservable status.",
  BUDGET_LIMIT_MISSING: "The required budget limit is not configured.",
  BUDGET_LIMIT_INACTIVE: "The required budget limit is not active.",
  CURRENCY_MISMATCH: "The currency does not match the budget limit.",
  INVALID_RESERVATION_AMOUNT: "The reservation amount must be positive.",
  BUDGET_EXCEEDED: "Reserving the amount would exceed the configured budget.",
  RESERVATION_INTEGRITY_VIOLATION: "Existing reservations for this attempt are inconsistent.",
  RESERVATION_CONFLICT: "A reservation conflict exists for this attempt.",
  DATABASE_TRANSACTION_FAILURE: "The financial operation could not be completed.",
};

export class AiProviderFinancialError extends Error {
  readonly code: AiProviderFinancialErrorCode;
  readonly retryable: boolean;

  constructor(code: AiProviderFinancialErrorCode, retryable = false) {
    super(SAFE_FINANCIAL_ERROR_MESSAGES[code]);
    this.name = "AiProviderFinancialError";
    this.code = code;
    this.retryable = retryable;
  }
}

// ============================================================
// Input types
// ============================================================

export type ReserveInput = {
  attemptId: string;
  jobId: string;
  amountUsd: string;
  currency: string;
  providerKey: string;
  /**
   * ISO date string (YYYY-MM-DD) in UTC for period calculation.
   * If not provided, uses current UTC date.
   */
  utcDate?: string;
};

/**
 * Result of a successful reserve() call.
 */
export type ReserveResult = {
  daily: AiProviderBudgetReservation;
  monthly: AiProviderBudgetReservation;
  /** `true` if this is an idempotent return of existing reservations. */
  idempotent: boolean;
};

// ============================================================
// Strict decimal string validation (no JavaScript Number/parseFloat)
// ============================================================

/**
 * Validate that a string is a valid positive decimal fitting numeric(12,4).
 *
 * Rules:
 * - Must match: digits, optional dot with 1-4 decimal digits
 * - No exponential notation (e/E)
 * - No NaN, Infinity, or non-numeric characters
 * - Max 12 total digits, max 4 after decimal point
 * - Must be strictly positive (> 0)
 * - No leading or trailing whitespace
 * - No JavaScript Number/parseFloat — all checks are string-based
 */
const DECIMAL_12_4_REGEX = /^\d{1,8}(\.\d{1,4})?$/;

export function validateDecimalString(value: string): string {
  if (!value || typeof value !== "string") {
    throw new AiProviderFinancialError("INVALID_RESERVATION_AMOUNT");
  }

  // Reject leading/trailing whitespace — do NOT trim
  if (value !== value.trim() || value.includes(" ")) {
    throw new AiProviderFinancialError("INVALID_RESERVATION_AMOUNT");
  }

  if (!DECIMAL_12_4_REGEX.test(value)) {
    throw new AiProviderFinancialError("INVALID_RESERVATION_AMOUNT");
  }

  // Reject zero: strip decimal point, check if all remaining chars are '0'
  const stripped = value.replace(/\./g, "");
  if (/^0+$/.test(stripped)) {
    throw new AiProviderFinancialError("INVALID_RESERVATION_AMOUNT");
  }

  return value;
}

// ============================================================
// Period helpers
// ============================================================

/**
 * Compute daily and monthly period_start from an ISO date string (UTC).
 *
 * - daily: the calendar date itself
 * - monthly: first day of the calendar month
 *
 * utcDate must be a valid YYYY-MM-DD string in UTC.
 * If not provided, uses current UTC date.
 */
export function computePeriods(utcDate: string): {
  dailyStart: string;
  monthlyStart: string;
} {
  // Validate date format: YYYY-MM-DD
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRegex.test(utcDate)) {
    throw new AiProviderFinancialError("INVALID_RESERVATION_AMOUNT");
  }

  // utcDate is YYYY-MM-DD
  const dailyStart = utcDate;
  const monthlyStart = utcDate.slice(0, 8) + "01"; // YYYY-MM-01
  return { dailyStart, monthlyStart };
}

// ============================================================
// Reservation validation helpers
// ============================================================

type ExistingReservation = {
  id: string;
  attemptId: string;
  jobId: string;
  periodType: string;
  periodStart: string;
  amountUsd: string;
  currency: string;
  status: string;
  actualCostUsd: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Validate a pair of existing reservations against expected parameters.
 */
function validateReservationPair(
  reservations: ExistingReservation[],
  expectedAmount: string,
  expectedCurrency: string,
  expectedDailyStart: string,
  expectedMonthlyStart: string,
): {
  valid: boolean;
  reason?: string;
  daily?: ExistingReservation;
  monthly?: ExistingReservation;
} {
  if (reservations.length !== 2) {
    return { valid: false, reason: "Expected exactly 2 reservations" };
  }

  const daily = reservations.find((r) => r.periodType === "daily");
  const monthly = reservations.find((r) => r.periodType === "monthly");

  if (!daily || !monthly) {
    return { valid: false, reason: "Missing daily or monthly reservation" };
  }

  // Check matching attempt_id and job_id
  if (daily.attemptId !== monthly.attemptId) {
    return { valid: false, reason: "Reservations have different attempt_ids" };
  }
  if (daily.jobId !== monthly.jobId) {
    return { valid: false, reason: "Reservations have different job_ids" };
  }

  // Check amounts
  if (daily.amountUsd !== expectedAmount || monthly.amountUsd !== expectedAmount) {
    return { valid: false, reason: "Amount mismatch between reservations" };
  }
  if (daily.currency !== expectedCurrency || monthly.currency !== expectedCurrency) {
    return { valid: false, reason: "Currency mismatch between reservations" };
  }

  // Check period_start
  if (daily.periodStart !== expectedDailyStart) {
    return { valid: false, reason: "Daily period_start mismatch" };
  }
  if (monthly.periodStart !== expectedMonthlyStart) {
    return { valid: false, reason: "Monthly period_start mismatch" };
  }

  return { valid: true, daily, monthly };
}

// ============================================================
// Budget calculation helpers
// ============================================================

/**
 * Calculate total consumed budget for a given period, provider, and currency.
 *
 * Formula: consumed = committed + active_reserved + orphaned_reserved
 *
 * - committed: SUM(actual_cost_usd) WHERE status = 'confirmed'
 * - active_reserved: SUM(amount_usd) WHERE status = 'active'
 * - orphaned_reserved: SUM(amount_usd) WHERE status = 'orphaned'
 * - released: NOT counted (already freed)
 *
 * Fail-closed: if any confirmed reservation has NULL actual_cost_usd,
 * returns 'NULL_COST' marker instead of a numeric value. The caller
 * must reject the operation — unknown confirmed cost is a financial
 * integrity violation.
 *
 * All arithmetic is performed in PostgreSQL numeric to preserve precision.
 * No JavaScript Number/parseFloat conversions — all values stay as strings.
 */
async function calculateConsumedBudget(
  db: Database,
  providerKey: string,
  periodType: string,
  periodStart: string,
  currency: string,
): Promise<string> {
  const result = await db.execute(
    sql`
      WITH budget_data AS (
        SELECT
          -- Detect NULL actual_cost_usd on confirmed reservations
          MAX(CASE
            WHEN r.status = 'confirmed' AND r.actual_cost_usd IS NULL THEN 1
            ELSE 0
          END) AS has_null_cost,
          COALESCE(
            SUM(
              CASE
                WHEN r.status = 'confirmed' THEN COALESCE(r.actual_cost_usd, '0')::numeric
                WHEN r.status IN ('active', 'orphaned') THEN r.amount_usd::numeric
                ELSE 0
              END
            ),
            0
          ) AS total
        FROM ai_provider_budget_reservations r
        INNER JOIN ai_provider_attempts a ON a.id = r.attempt_id
        WHERE a.provider_key = ${providerKey}
          AND r.period_type = ${periodType}
          AND r.period_start = ${periodStart}
          AND r.currency = ${currency}
      )
      SELECT
        CASE
          WHEN has_null_cost = 1 THEN 'NULL_COST'
          ELSE total::text
        END AS result
      FROM budget_data
    `,
  );

  return String((result[0] as Record<string, unknown>).result);
}

// ============================================================
// Main reserve() function
// ============================================================

/**
 * Atomically reserve budget for a single provider attempt.
 *
 * Lock order (must be preserved for deadlock prevention):
 * 1. Attempt (SELECT ... FOR UPDATE)
 * 2. Daily Budget Limit (SELECT ... FOR UPDATE)
 * 3. Monthly Budget Limit (SELECT ... FOR UPDATE)
 * 4. All existing Reservations for the attempt
 *
 * Creates exactly two reservations: daily + monthly.
 * Fails if any existing reservation pair is inconsistent.
 * Returns existing pair idempotently if parameters match.
 */
export async function reserve(
  db: Database,
  input: ReserveInput,
): Promise<ReserveResult> {
  const { attemptId, jobId, amountUsd, currency, providerKey, utcDate } = input;

  // Strict decimal string validation (no JavaScript Number/parseFloat)
  const validatedAmount = validateDecimalString(amountUsd);

  // Compute periods from a single moment
  const dateStr = utcDate ?? new Date(Date.now()).toISOString().slice(0, 10);
  const { dailyStart, monthlyStart } = computePeriods(dateStr);

  // Execute entire operation in a single transaction
  return db.transaction(async (tx) => {
    // ========================================
    // Step 1: Lock Attempt (first, always)
    // ========================================
    const [attempt] = await tx
      .select()
      .from(aiProviderAttempts)
      .where(sql`${aiProviderAttempts.id} = ${attemptId}`)
      .for("update");

    if (!attempt) {
      throw new AiProviderFinancialError("ATTEMPT_NOT_FOUND");
    }

    // Verify job_id matches
    if (attempt.jobId !== jobId) {
      throw new AiProviderFinancialError("JOB_MISMATCH");
    }

    // Verify provider_key matches attempt
    if (attempt.providerKey !== providerKey) {
      throw new AiProviderFinancialError("RESERVATION_CONFLICT");
    }

    // Check valid status for reservation
    // Only 'reserved' status allows creating new reservations
    if (attempt.status !== "reserved") {
      throw new AiProviderFinancialError("INVALID_ATTEMPT_STATUS");
    }

    // ========================================
    // Step 2: Lock Daily Budget Limit
    // ========================================
    const [dailyLimit] = await tx
      .select()
      .from(aiProviderBudgetLimits)
      .where(
        sql`
          ${aiProviderBudgetLimits.providerKey} = ${providerKey}
          AND ${aiProviderBudgetLimits.periodType} = 'daily'
          AND ${aiProviderBudgetLimits.periodStart} = ${dailyStart}
        `,
      )
      .for("update");

    if (!dailyLimit) {
      throw new AiProviderFinancialError("BUDGET_LIMIT_MISSING");
    }

    if (!dailyLimit.isActive) {
      throw new AiProviderFinancialError("BUDGET_LIMIT_INACTIVE");
    }

    if (dailyLimit.currency !== currency) {
      throw new AiProviderFinancialError("CURRENCY_MISMATCH");
    }

    // ========================================
    // Step 3: Lock Monthly Budget Limit
    // ========================================
    const [monthlyLimit] = await tx
      .select()
      .from(aiProviderBudgetLimits)
      .where(
        sql`
          ${aiProviderBudgetLimits.providerKey} = ${providerKey}
          AND ${aiProviderBudgetLimits.periodType} = 'monthly'
          AND ${aiProviderBudgetLimits.periodStart} = ${monthlyStart}
        `,
      )
      .for("update");

    if (!monthlyLimit) {
      throw new AiProviderFinancialError("BUDGET_LIMIT_MISSING");
    }

    if (!monthlyLimit.isActive) {
      throw new AiProviderFinancialError("BUDGET_LIMIT_INACTIVE");
    }

    if (monthlyLimit.currency !== currency) {
      throw new AiProviderFinancialError("CURRENCY_MISMATCH");
    }

    // ========================================
    // Step 4: Check ALL existing reservations (no status filter)
    // ========================================
    const allReservations = await tx
      .select()
      .from(aiProviderBudgetReservations)
      .where(sql`${aiProviderBudgetReservations.attemptId} = ${attemptId}`);

    if (allReservations.length === 0) {
      // Case A: No reservations — proceed to create pair
    } else if (allReservations.length === 1) {
      // Case B: Single reservation — integrity violation
      throw new AiProviderFinancialError("RESERVATION_INTEGRITY_VIOLATION");
    } else if (allReservations.length === 2) {
      // Case D: Two reservations — validate the pair
      const validation = validateReservationPair(
        allReservations as ExistingReservation[],
        amountUsd,
        currency,
        dailyStart,
        monthlyStart,
      );

      if (!validation.valid) {
        throw new AiProviderFinancialError("RESERVATION_INTEGRITY_VIOLATION");
      }

      // Check statuses of existing pair
      const dailyRes = validation.daily!;
      const monthlyRes = validation.monthly!;

      // If both are active and parameters match — idempotent return
      if (
        dailyRes.status === "active" &&
        monthlyRes.status === "active"
      ) {
        return {
          daily: dailyRes as unknown as AiProviderBudgetReservation,
          monthly: monthlyRes as unknown as AiProviderBudgetReservation,
          idempotent: true,
        };
      }

      // If any is confirmed or released — reject
      if (
        dailyRes.status === "confirmed" ||
        dailyRes.status === "released" ||
        monthlyRes.status === "confirmed" ||
        monthlyRes.status === "released"
      ) {
        throw new AiProviderFinancialError("RESERVATION_CONFLICT");
      }

      // orphaned or other statuses — reject (do not auto-activate)
      throw new AiProviderFinancialError("RESERVATION_CONFLICT");
    } else {
      // Case C: More than 2 — integrity violation
      throw new AiProviderFinancialError("RESERVATION_INTEGRITY_VIOLATION");
    }

    // ========================================
    // Step 5: Check budget availability
    // ========================================
    // Formula: available = limit - committed - active_reserved - orphaned_reserved
    // consumed = SUM(actual_cost_usd WHERE confirmed) + SUM(amount_usd WHERE active/orphaned)
    const dailyConsumed = await calculateConsumedBudget(
      tx,
      providerKey,
      "daily",
      dailyStart,
      currency,
    );

    // Fail-closed: NULL actual_cost_usd on confirmed reservation is a financial integrity violation
    if (dailyConsumed === "NULL_COST") {
      throw new AiProviderFinancialError("RESERVATION_INTEGRITY_VIOLATION");
    }

    const monthlyConsumed = await calculateConsumedBudget(
      tx,
      providerKey,
      "monthly",
      monthlyStart,
      currency,
    );

    // Fail-closed: NULL actual_cost_usd on confirmed reservation is a financial integrity violation
    if (monthlyConsumed === "NULL_COST") {
      throw new AiProviderFinancialError("RESERVATION_INTEGRITY_VIOLATION");
    }

    // Check daily budget: limit - consumed - new <= 0
    const dailyCheck = await tx.execute(
      sql`
        SELECT
          (${dailyLimit.limitAmountUsd}::numeric - (${dailyConsumed}::numeric) - (${validatedAmount}::numeric)) >= 0 as within_budget
      `,
    );

    if (!(dailyCheck[0].within_budget as boolean)) {
      throw new AiProviderFinancialError("BUDGET_EXCEEDED");
    }

    // Check monthly budget: limit - consumed - new <= 0
    const monthlyCheck = await tx.execute(
      sql`
        SELECT
          (${monthlyLimit.limitAmountUsd}::numeric - (${monthlyConsumed}::numeric) - (${validatedAmount}::numeric)) >= 0 as within_budget
      `,
    );

    if (!(monthlyCheck[0].within_budget as boolean)) {
      throw new AiProviderFinancialError("BUDGET_EXCEEDED");
    }

    // ========================================
    // Step 6: Create both reservations atomically
    // ========================================
    const dailyReservation: NewAiProviderBudgetReservation = {
      attemptId,
      jobId,
      periodType: "daily",
      periodStart: dailyStart,
      amountUsd,
      currency,
      status: "active",
      actualCostUsd: null,
    };

    const monthlyReservation: NewAiProviderBudgetReservation = {
      attemptId,
      jobId,
      periodType: "monthly",
      periodStart: monthlyStart,
      amountUsd,
      currency,
      status: "active",
      actualCostUsd: null,
    };

    const [createdDaily] = await tx
      .insert(aiProviderBudgetReservations)
      .values(dailyReservation)
      .returning();

    const [createdMonthly] = await tx
      .insert(aiProviderBudgetReservations)
      .values(monthlyReservation)
      .returning();

    if (!createdDaily || !createdMonthly) {
      throw new AiProviderFinancialError("DATABASE_TRANSACTION_FAILURE");
    }

    return {
      daily: createdDaily,
      monthly: createdMonthly,
      idempotent: false,
    };
  });
}

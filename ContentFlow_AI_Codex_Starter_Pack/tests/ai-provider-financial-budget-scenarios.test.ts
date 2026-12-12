import { describe, it, expect, afterAll } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { reserve } from "@/lib/ai-provider-financial";
import * as schema from "@/db/schema";

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) throw new Error("DATABASE_URL is required");
const sqlClient = postgres(dbUrl, { max: 10, connect_timeout: 10 });
const db = drizzle(sqlClient, { schema });

// Full FK chain: users → workspaces (trigger) → projects → source_materials → material_processing_jobs → ai_provider_attempts
async function createFullChain() {
  const [user] = await sqlClient`INSERT INTO users (id, name, email, email_verified) VALUES (gen_random_uuid()::text, 'Test User', 'test-' || gen_random_uuid()::text || '@test.local', false) RETURNING id`;
  const [ws] = await sqlClient`SELECT id FROM workspaces WHERE user_id = ${user.id}`;
  const [project] = await sqlClient`INSERT INTO projects (workspace_id, title) VALUES (${ws.id}, 'test-' || gen_random_uuid()::text) RETURNING id`;
  const [material] = await sqlClient`INSERT INTO source_materials (project_id, title, source_type, file_size_bytes, mime_type, status) VALUES (${project.id}, 'test-material', 'text', 100, 'text/plain', 'ready') RETURNING id`;
  const [job] = await sqlClient`INSERT INTO material_processing_jobs (material_id, status, content_sha256, pipeline_version, normalizer_version, chunker_version, provider_key, provider_version) VALUES (${material.id}, 'queued', repeat('a', 64), '1.0', '1.0', '1.0', 'mock', '1') RETURNING id`;
  const [attempt] = await sqlClient`INSERT INTO ai_provider_attempts (job_id, attempt_number, provider_key, provider_version, status) VALUES (${job.id}, 1, 'mock', '1', 'reserved') RETURNING id`;
  return { userId: user.id, workspaceId: ws.id, projectId: project.id, materialId: material.id, jobId: job.id, attemptId: attempt.id };
}

async function createBudgetLimitsFor(date: string) {
  const dailyDate = date;
  const monthlyDate = date.slice(0, 8) + "01";
  await sqlClient`INSERT INTO ai_provider_budget_limits (provider_key, period_type, period_start, limit_amount_usd, currency, is_active) VALUES ('mock', 'daily', ${dailyDate}, '100.0000', 'USD', true) ON CONFLICT DO NOTHING`;
  await sqlClient`INSERT INTO ai_provider_budget_limits (provider_key, period_type, period_start, limit_amount_usd, currency, is_active) VALUES ('mock', 'monthly', ${monthlyDate}, '500.0000', 'USD', true) ON CONFLICT DO NOTHING`;
}

// Helper to insert reservation pair for an attempt
async function insertReservationPair(
  attemptId: string,
  jobId: string,
  dailyDate: string,
  monthlyDate: string,
  amountUsd: string,
  currency: string,
  status: string,
  actualCostUsd?: string | null,
) {
  if (actualCostUsd !== undefined) {
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status, actual_cost_usd) VALUES (${attemptId}, ${jobId}, 'daily', ${dailyDate}, ${amountUsd}, ${currency}, ${status}, ${actualCostUsd}), (${attemptId}, ${jobId}, 'monthly', ${monthlyDate}, ${amountUsd}, ${currency}, ${status}, ${actualCostUsd})`;
  } else {
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status) VALUES (${attemptId}, ${jobId}, 'daily', ${dailyDate}, ${amountUsd}, ${currency}, ${status}), (${attemptId}, ${jobId}, 'monthly', ${monthlyDate}, ${amountUsd}, ${currency}, ${status})`;
  }
}

describe("reserve() budget formula scenarios", () => {
  afterAll(async () => {
    await sqlClient`DELETE FROM ai_provider_budget_reservations`;
    await sqlClient`DELETE FROM ai_provider_attempts`;
    await sqlClient`DELETE FROM material_processing_jobs`;
    await sqlClient`DELETE FROM source_materials`;
    await sqlClient`DELETE FROM projects`;
    await sqlClient`DELETE FROM workspaces`;
    await sqlClient`DELETE FROM users`;
    await sqlClient.end();
  });

  // ============================================================
  // Scenario A: confirmed actual_cost 80 + new reserve 21 > limit 100 => reject
  // ============================================================
  it("Scenario A: committed 80 + new reserve 21 > limit 100 => reject", async () => {
    const testDate = "2026-03-15";
    const monthlyDate = testDate.slice(0, 8) + "01";
    await createBudgetLimitsFor(testDate);

    // Create an attempt with a confirmed reservation (actual_cost_usd = 80)
    const { jobId: jobIdA, attemptId: attIdA } = await createFullChain();
    await insertReservationPair(attIdA, jobIdA, testDate, monthlyDate, "100.0000", "USD", "confirmed", "80.0000");

    // Now reserve for a NEW attempt — budget consumed = 80, remaining = 20, new = 21 => exceed
    const { jobId: jobIdNew, attemptId: attIdNew } = await createFullChain();
    await expect(reserve(db, { attemptId: attIdNew, jobId: jobIdNew, amountUsd: "21.0000", currency: "USD", providerKey: "mock", utcDate: testDate })).rejects.toThrow("Reserving the amount would exceed the configured budget.");
  });

  // ============================================================
  // Scenario B: orphaned 80 + new reserve 21 > limit 100 => reject
  // ============================================================
  it("Scenario B: orphaned 80 + new reserve 21 > limit 100 => reject", async () => {
    const testDate = "2026-03-16";
    const monthlyDate = testDate.slice(0, 8) + "01";
    await createBudgetLimitsFor(testDate);

    // Create an attempt with an orphaned reservation (amount_usd = 80)
    const { jobId: jobIdB, attemptId: attIdB } = await createFullChain();
    await insertReservationPair(attIdB, jobIdB, testDate, monthlyDate, "80.0000", "USD", "orphaned");

    // Now reserve for a NEW attempt — budget consumed = 80, remaining = 20, new = 21 => exceed
    const { jobId: jobIdNew, attemptId: attIdNew } = await createFullChain();
    await expect(reserve(db, { attemptId: attIdNew, jobId: jobIdNew, amountUsd: "21.0000", currency: "USD", providerKey: "mock", utcDate: testDate })).rejects.toThrow("Reserving the amount would exceed the configured budget.");
  });

  // ============================================================
  // Scenario C: committed 40 + active 30 + orphaned 20 + new 11 > limit 100 => reject
  // Uses SEPARATE attempts for each reservation (unique index constraint)
  // ============================================================
  it("Scenario C: committed 40 + active 30 + orphaned 20 + new 11 > limit 100 => reject", async () => {
    const testDate = "2026-03-17";
    const monthlyDate = testDate.slice(0, 8) + "01";
    await createBudgetLimitsFor(testDate);

    // Attempt A: confirmed reservation (actual_cost_usd = 40)
    const { jobId: jobIdC1, attemptId: attIdC1 } = await createFullChain();
    await insertReservationPair(attIdC1, jobIdC1, testDate, monthlyDate, "100.0000", "USD", "confirmed", "40.0000");

    // Attempt B: active reservation (amount_usd = 30)
    const { jobId: jobIdC2, attemptId: attIdC2 } = await createFullChain();
    await insertReservationPair(attIdC2, jobIdC2, testDate, monthlyDate, "30.0000", "USD", "active");

    // Attempt C: orphaned reservation (amount_usd = 20)
    const { jobId: jobIdC3, attemptId: attIdC3 } = await createFullChain();
    await insertReservationPair(attIdC3, jobIdC3, testDate, monthlyDate, "20.0000", "USD", "orphaned");

    // Total consumed: 40 (confirmed) + 30 (active) + 20 (orphaned) = 90
    // Remaining: 100 - 90 = 10, new = 11 => exceed
    const { jobId: jobIdNew, attemptId: attIdNew } = await createFullChain();
    await expect(reserve(db, { attemptId: attIdNew, jobId: jobIdNew, amountUsd: "11.0000", currency: "USD", providerKey: "mock", utcDate: testDate })).rejects.toThrow("Reserving the amount would exceed the configured budget.");
  });

  // ============================================================
  // Scenario D: released 80 does not block new reserve 100 => accept
  // ============================================================
  it("Scenario D: released 80 does not block new reserve 100 => accept", async () => {
    const testDate = "2026-03-18";
    const monthlyDate = testDate.slice(0, 8) + "01";
    await createBudgetLimitsFor(testDate);

    // Create an attempt with a released reservation (amount_usd = 80)
    const { jobId: jobIdD, attemptId: attIdD } = await createFullChain();
    await insertReservationPair(attIdD, jobIdD, testDate, monthlyDate, "80.0000", "USD", "released");

    // Released reservations are NOT counted in consumed budget
    // consumed = 0, remaining = 100, new = 100 => accept
    const { jobId: jobIdNew, attemptId: attIdNew } = await createFullChain();
    const result = await reserve(db, { attemptId: attIdNew, jobId: jobIdNew, amountUsd: "100.0000", currency: "USD", providerKey: "mock", utcDate: testDate });
    expect(result.idempotent).toBe(false);
    expect(result.daily.amountUsd).toBe("100.0000");
  });

  // ============================================================
  // Scenario E: committed 40 + active 20 + orphaned 10 + new 30 = limit 100 => accept
  // Uses SEPARATE attempts for each reservation (unique index constraint)
  // ============================================================
  it("Scenario E: committed 40 + active 20 + orphaned 10 + new 30 = limit 100 => accept", async () => {
    const testDate = "2026-03-19";
    const monthlyDate = testDate.slice(0, 8) + "01";
    await createBudgetLimitsFor(testDate);

    // Attempt A: confirmed reservation (actual_cost_usd = 40)
    const { jobId: jobIdE1, attemptId: attIdE1 } = await createFullChain();
    await insertReservationPair(attIdE1, jobIdE1, testDate, monthlyDate, "100.0000", "USD", "confirmed", "40.0000");

    // Attempt B: active reservation (amount_usd = 20)
    const { jobId: jobIdE2, attemptId: attIdE2 } = await createFullChain();
    await insertReservationPair(attIdE2, jobIdE2, testDate, monthlyDate, "20.0000", "USD", "active");

    // Attempt C: orphaned reservation (amount_usd = 10)
    const { jobId: jobIdE3, attemptId: attIdE3 } = await createFullChain();
    await insertReservationPair(attIdE3, jobIdE3, testDate, monthlyDate, "10.0000", "USD", "orphaned");

    // Total consumed: 40 (confirmed) + 20 (active) + 10 (orphaned) = 70
    // Remaining: 100 - 70 = 30, new = 30 => accept (exactly at limit)
    const { jobId: jobIdNew, attemptId: attIdNew } = await createFullChain();
    const result = await reserve(db, { attemptId: attIdNew, jobId: jobIdNew, amountUsd: "30.0000", currency: "USD", providerKey: "mock", utcDate: testDate });
    expect(result.idempotent).toBe(false);
    expect(result.daily.amountUsd).toBe("30.0000");
  });
});

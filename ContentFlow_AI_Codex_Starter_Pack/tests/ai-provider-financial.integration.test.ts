import { describe, it, expect, beforeAll, afterAll } from "vitest";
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
  // Insert user → trigger auto-creates workspace
  const [user] = await sqlClient`INSERT INTO users (id, name, email, email_verified) VALUES (gen_random_uuid()::text, 'Test User', 'test-' || gen_random_uuid()::text || '@test.local', false) RETURNING id`;
  // Get workspace created by trigger
  const [ws] = await sqlClient`SELECT id FROM workspaces WHERE user_id = ${user.id}`;
  // Create project
  const [project] = await sqlClient`INSERT INTO projects (workspace_id, title) VALUES (${ws.id}, 'test-' || gen_random_uuid()::text) RETURNING id`;
  // Create source material
  const [material] = await sqlClient`INSERT INTO source_materials (project_id, title, source_type, file_size_bytes, mime_type, status) VALUES (${project.id}, 'test-material', 'text', 100, 'text/plain', 'ready') RETURNING id`;
  // Create job
  const [job] = await sqlClient`INSERT INTO material_processing_jobs (material_id, status, content_sha256, pipeline_version, normalizer_version, chunker_version, provider_key, provider_version) VALUES (${material.id}, 'queued', repeat('a', 64), '1.0', '1.0', '1.0', 'mock', '1') RETURNING id`;
  // Create attempt
  const [attempt] = await sqlClient`INSERT INTO ai_provider_attempts (job_id, attempt_number, provider_key, provider_version, status) VALUES (${job.id}, 1, 'mock', '1', 'reserved') RETURNING id`;
  return { userId: user.id, workspaceId: ws.id, projectId: project.id, materialId: material.id, jobId: job.id, attemptId: attempt.id };
}

async function createBudgetLimits() {
  await sqlClient`INSERT INTO ai_provider_budget_limits (provider_key, period_type, period_start, limit_amount_usd, currency, is_active) VALUES ('mock', 'daily', '2026-03-15', '100.0000', 'USD', true) ON CONFLICT DO NOTHING`;
  await sqlClient`INSERT INTO ai_provider_budget_limits (provider_key, period_type, period_start, limit_amount_usd, currency, is_active) VALUES ('mock', 'monthly', '2026-03-01', '500.0000', 'USD', true) ON CONFLICT DO NOTHING`;
}

async function createBudgetLimitsFor(date: string) {
  const dailyDate = date;
  const monthlyDate = date.slice(0, 8) + "01";
  await sqlClient`INSERT INTO ai_provider_budget_limits (provider_key, period_type, period_start, limit_amount_usd, currency, is_active) VALUES ('mock', 'daily', ${dailyDate}, '100.0000', 'USD', true) ON CONFLICT DO NOTHING`;
  await sqlClient`INSERT INTO ai_provider_budget_limits (provider_key, period_type, period_start, limit_amount_usd, currency, is_active) VALUES ('mock', 'monthly', ${monthlyDate}, '500.0000', 'USD', true) ON CONFLICT DO NOTHING`;
}

describe("reserve() integration tests", () => {
  beforeAll(async () => { await createBudgetLimits(); });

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

  it("successfully creates two reservations (daily + monthly)", async () => {
    const { jobId, attemptId } = await createFullChain();
    const result = await reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: "2026-03-15" });
    expect(result.idempotent).toBe(false);
    expect(result.daily.periodType).toBe("daily");
    expect(result.daily.periodStart).toBe("2026-03-15");
    expect(result.daily.amountUsd).toBe("10.0000");
    expect(result.monthly.periodType).toBe("monthly");
    expect(result.monthly.periodStart).toBe("2026-03-01");
    expect(result.monthly.amountUsd).toBe("10.0000");
  });

  it("rejects when attempt not found", async () => {
    await expect(reserve(db, { attemptId: "00000000-0000-0000-0000-000000000000", jobId: "00000000-0000-0000-0000-000000000000", amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: "2026-03-15" })).rejects.toThrow("The provider attempt does not exist.");
  });

  it("rejects when job mismatch", async () => {
    const { attemptId } = await createFullChain();
    await expect(reserve(db, { attemptId, jobId: "00000000-0000-0000-0000-000000000000", amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: "2026-03-15" })).rejects.toThrow("The attempt does not belong to the specified job.");
  });

  it("rejects when budget limit missing", async () => {
    // Create chain with 'other-provider' directly
    const [user] = await sqlClient`INSERT INTO users (id, name, email, email_verified) VALUES (gen_random_uuid()::text, 'Test User', 'test-' || gen_random_uuid()::text || '@test.local', false) RETURNING id`;
    const [ws] = await sqlClient`SELECT id FROM workspaces WHERE user_id = ${user.id}`;
    const [project] = await sqlClient`INSERT INTO projects (workspace_id, title) VALUES (${ws.id}, 'test-' || gen_random_uuid()::text) RETURNING id`;
    const [material] = await sqlClient`INSERT INTO source_materials (project_id, title, source_type, file_size_bytes, mime_type, status) VALUES (${project.id}, 'test-material', 'text', 100, 'text/plain', 'ready') RETURNING id`;
    const [job] = await sqlClient`INSERT INTO material_processing_jobs (material_id, status, content_sha256, pipeline_version, normalizer_version, chunker_version, provider_key, provider_version) VALUES (${material.id}, 'queued', repeat('a', 64), '1.0', '1.0', '1.0', 'other-provider', '1') RETURNING id`;
    const [attempt] = await sqlClient`INSERT INTO ai_provider_attempts (job_id, attempt_number, provider_key, provider_version, status) VALUES (${job.id}, 1, 'other-provider', '1', 'reserved') RETURNING id`;
    await expect(reserve(db, { attemptId: attempt.id, jobId: job.id, amountUsd: "10.0000", currency: "USD", providerKey: "other-provider", utcDate: "2026-03-15" })).rejects.toThrow("The required budget limit is not configured.");
  });

  it("rejects when budget exceeded", async () => {
    const { jobId, attemptId } = await createFullChain();
    await expect(reserve(db, { attemptId, jobId, amountUsd: "200.0000", currency: "USD", providerKey: "mock", utcDate: "2026-03-15" })).rejects.toThrow("Reserving the amount would exceed the configured budget.");
  });

  it("rejects when amount is zero", async () => {
    const { jobId, attemptId } = await createFullChain();
    await expect(reserve(db, { attemptId, jobId, amountUsd: "0.0000", currency: "USD", providerKey: "mock", utcDate: "2026-03-15" })).rejects.toThrow("The reservation amount must be positive.");
  });

  it("rejects when amount is negative", async () => {
    const { jobId, attemptId } = await createFullChain();
    await expect(reserve(db, { attemptId, jobId, amountUsd: "-5.0000", currency: "USD", providerKey: "mock", utcDate: "2026-03-15" })).rejects.toThrow("The reservation amount must be positive.");
  });

  it("idempotent: returns existing active pair with identical parameters", async () => {
    await createBudgetLimitsFor("2026-04-20");
    const { jobId, attemptId } = await createFullChain();
    const first = await reserve(db, { attemptId, jobId, amountUsd: "5.0000", currency: "USD", providerKey: "mock", utcDate: "2026-04-20" });
    expect(first.idempotent).toBe(false);
    const second = await reserve(db, { attemptId, jobId, amountUsd: "5.0000", currency: "USD", providerKey: "mock", utcDate: "2026-04-20" });
    expect(second.idempotent).toBe(true);
    expect(second.daily.id).toBe(first.daily.id);
    expect(second.monthly.id).toBe(first.monthly.id);
  });

  it("rejects: single reservation (integrity violation)", async () => {
    await createBudgetLimitsFor("2026-05-10");
    const { jobId, attemptId } = await createFullChain();
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status) VALUES (${attemptId}, ${jobId}, 'daily', '2026-05-10', '10.0000', 'USD', 'active')`;
    await expect(reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: "2026-05-10" })).rejects.toThrow("Existing reservations for this attempt are inconsistent.");
  });

  it("rejects: mixed statuses pair (active + orphaned = conflict)", async () => {
    await createBudgetLimitsFor("2026-06-15");
    const { jobId, attemptId } = await createFullChain();
    // Insert one active daily + one orphaned monthly — mixed statuses should conflict
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status) VALUES (${attemptId}, ${jobId}, 'daily', '2026-06-15', '10.0000', 'USD', 'active')`;
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status) VALUES (${attemptId}, ${jobId}, 'monthly', '2026-06-01', '10.0000', 'USD', 'orphaned')`;
    await expect(reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: "2026-06-15" })).rejects.toThrow("A reservation conflict exists for this attempt.");
  });

  it("rejects: active pair with different amount (conflict)", async () => {
    await createBudgetLimitsFor("2026-07-20");
    const { jobId, attemptId } = await createFullChain();
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status) VALUES (${attemptId}, ${jobId}, 'daily', '2026-07-20', '10.0000', 'USD', 'active'), (${attemptId}, ${jobId}, 'monthly', '2026-07-01', '10.0000', 'USD', 'active')`;
    await expect(reserve(db, { attemptId, jobId, amountUsd: "15.0000", currency: "USD", providerKey: "mock", utcDate: "2026-07-20" })).rejects.toThrow("Existing reservations for this attempt are inconsistent.");
  });

  it("rejects: active pair with different currency (conflict)", async () => {
    await createBudgetLimitsFor("2026-08-20");
    const { jobId, attemptId } = await createFullChain();
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status) VALUES (${attemptId}, ${jobId}, 'daily', '2026-08-20', '10.0000', 'USD', 'active'), (${attemptId}, ${jobId}, 'monthly', '2026-08-01', '10.0000', 'USD', 'active')`;
    // Currency mismatch is caught at budget limit level before pair validation
    await expect(reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "EUR", providerKey: "mock", utcDate: "2026-08-20" })).rejects.toThrow("The currency does not match the budget limit.");
  });

  it("rejects: orphaned pair (conflict)", async () => {
    await createBudgetLimitsFor("2026-09-10");
    const { jobId, attemptId } = await createFullChain();
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status) VALUES (${attemptId}, ${jobId}, 'daily', '2026-09-10', '10.0000', 'USD', 'orphaned'), (${attemptId}, ${jobId}, 'monthly', '2026-09-01', '10.0000', 'USD', 'orphaned')`;
    await expect(reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: "2026-09-10" })).rejects.toThrow("A reservation conflict exists for this attempt.");
  });

  it("rejects: confirmed pair (conflict)", async () => {
    await createBudgetLimitsFor("2026-10-10");
    const { jobId, attemptId } = await createFullChain();
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status, actual_cost_usd) VALUES (${attemptId}, ${jobId}, 'daily', '2026-10-10', '10.0000', 'USD', 'confirmed', '8.0000'), (${attemptId}, ${jobId}, 'monthly', '2026-10-01', '10.0000', 'USD', 'confirmed', '8.0000')`;
    await expect(reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: "2026-10-10" })).rejects.toThrow("A reservation conflict exists for this attempt.");
  });

  it("rejects: released pair (conflict)", async () => {
    await createBudgetLimitsFor("2026-11-10");
    const { jobId, attemptId } = await createFullChain();
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status) VALUES (${attemptId}, ${jobId}, 'daily', '2026-11-10', '10.0000', 'USD', 'released'), (${attemptId}, ${jobId}, 'monthly', '2026-11-01', '10.0000', 'USD', 'released')`;
    await expect(reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: "2026-11-10" })).rejects.toThrow("A reservation conflict exists for this attempt.");
  });

  it("rejects: wrong daily/monthly distribution (integrity error)", async () => {
    await createBudgetLimitsFor("2026-12-10");
    const { jobId, attemptId } = await createFullChain();
    // Insert daily + monthly with WRONG monthly date (Nov instead of Dec)
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status) VALUES (${attemptId}, ${jobId}, 'daily', '2026-12-10', '10.0000', 'USD', 'active'), (${attemptId}, ${jobId}, 'monthly', '2026-11-01', '10.0000', 'USD', 'active')`;
    await expect(reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: "2026-12-10" })).rejects.toThrow("Existing reservations for this attempt are inconsistent.");
  });

  it("rejects: mismatched job_id between daily and monthly (integrity error)", async () => {
    await createBudgetLimitsFor("2026-12-10");
    const { jobId, attemptId } = await createFullChain();
    const { jobId: jobId2 } = await createFullChain();
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status) VALUES (${attemptId}, ${jobId}, 'daily', '2026-12-10', '10.0000', 'USD', 'active'), (${attemptId}, ${jobId2}, 'monthly', '2026-12-01', '10.0000', 'USD', 'active')`;
    await expect(reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: "2026-12-10" })).rejects.toThrow("Existing reservations for this attempt are inconsistent.");
  });

  // ============================================================
  // Fail-closed: confirmed reservation with NULL actual_cost_usd
  // ============================================================
  it("rejects: confirmed reservation with NULL actual_cost_usd causes fail-closed", async () => {
    const testDate = "2026-12-15";
    await createBudgetLimitsFor(testDate);

    // Create an attempt with a confirmed reservation that has NULL actual_cost_usd
    const { jobId: jobIdNull, attemptId: attIdNull } = await createFullChain();
    const monthlyDateNull = testDate.slice(0, 8) + "01";
    await sqlClient`INSERT INTO ai_provider_budget_reservations (attempt_id, job_id, period_type, period_start, amount_usd, currency, status, actual_cost_usd) VALUES (${attIdNull}, ${jobIdNull}, 'daily', ${testDate}, '100.0000', 'USD', 'confirmed', NULL), (${attIdNull}, ${jobIdNull}, 'monthly', ${monthlyDateNull}, '100.0000', 'USD', 'confirmed', NULL)`;

    // Verify the reservation was created with NULL actual_cost_usd
    const verify = await sqlClient`SELECT actual_cost_usd FROM ai_provider_budget_reservations WHERE attempt_id = ${attIdNull} AND period_type = 'daily'`;
    expect(verify[0].actual_cost_usd).toBeNull();

    // Try to reserve for a NEW attempt — should fail with RESERVATION_INTEGRITY_VIOLATION
    const { jobId: jobIdNew, attemptId: attIdNew } = await createFullChain();
    await expect(reserve(db, { attemptId: attIdNew, jobId: jobIdNew, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: testDate })).rejects.toThrow("Existing reservations for this attempt are inconsistent.");

    // Verify the NULL reservation was NOT modified
    const verifyAfter = await sqlClient`SELECT actual_cost_usd FROM ai_provider_budget_reservations WHERE attempt_id = ${attIdNull} AND period_type = 'daily'`;
    expect(verifyAfter[0].actual_cost_usd).toBeNull();
  });
});

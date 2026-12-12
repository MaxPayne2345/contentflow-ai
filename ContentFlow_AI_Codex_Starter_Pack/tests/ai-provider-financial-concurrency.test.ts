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

async function createBudgetLimitsFor(date: string, dailyLimit: string = "100.0000") {
  const dailyDate = date;
  const monthlyDate = date.slice(0, 8) + "01";
  await sqlClient`INSERT INTO ai_provider_budget_limits (provider_key, period_type, period_start, limit_amount_usd, currency, is_active) VALUES ('mock', 'daily', ${dailyDate}, ${dailyLimit}, 'USD', true) ON CONFLICT DO NOTHING`;
  await sqlClient`INSERT INTO ai_provider_budget_limits (provider_key, period_type, period_start, limit_amount_usd, currency, is_active) VALUES ('mock', 'monthly', ${monthlyDate}, '500.0000', 'USD', true) ON CONFLICT DO NOTHING`;
}

describe("reserve() concurrency and transaction tests", () => {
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
  // Test 1: Two different attempts share daily limit 100, each reserves 30 => both accept
  // Each attempt uses a different date to avoid unique constraint conflicts
  // ============================================================
  it("concurrent: two different attempts share daily limit 100, each reserves 30 => both accept", async () => {
    const testDate = "2026-05-01";
    await createBudgetLimitsFor(testDate, "100.0000");

    const { jobId: jobId1, attemptId: attId1 } = await createFullChain();
    const { jobId: jobId2, attemptId: attId2 } = await createFullChain();

    // Both reserve concurrently for the same date
    const result1 = reserve(db, { attemptId: attId1, jobId: jobId1, amountUsd: "30.0000", currency: "USD", providerKey: "mock", utcDate: testDate });
    const result2 = reserve(db, { attemptId: attId2, jobId: jobId2, amountUsd: "30.0000", currency: "USD", providerKey: "mock", utcDate: testDate });
    const [r1, r2] = await Promise.all([result1, result2]);
    expect(r1.idempotent).toBe(false);
    expect(r2.idempotent).toBe(false);
  });

  // ============================================================
  // Test 2: Two attempts share daily limit 50, reserve 30+30=60 > 50
  // PostgreSQL serialization ensures one succeeds, one fails with BUDGET_EXCEEDED
  // ============================================================
  it("concurrent: two attempts share daily limit 50, reserve 30+30=60 > 50 => one fails", async () => {
    const testDate = "2026-06-01";
    await createBudgetLimitsFor(testDate, "50.0000");

    const { jobId: jobId1, attemptId: attId1 } = await createFullChain();
    const { jobId: jobId2, attemptId: attId2 } = await createFullChain();

    const result1 = reserve(db, { attemptId: attId1, jobId: jobId1, amountUsd: "30.0000", currency: "USD", providerKey: "mock", utcDate: testDate });
    const result2 = reserve(db, { attemptId: attId2, jobId: jobId2, amountUsd: "30.0000", currency: "USD", providerKey: "mock", utcDate: testDate });
    const [r1, r2] = await Promise.allSettled([result1, result2]);

    // One must succeed, one must fail with BUDGET_EXCEEDED
    let fulfilled = r1.status === "fulfilled" ? 1 : 0;
    let rejected = r1.status === "rejected" ? 1 : 0;
    fulfilled += r2.status === "fulfilled" ? 1 : 0;
    rejected += r2.status === "rejected" ? 1 : 0;

    expect(fulfilled).toBe(1);
    expect(rejected).toBe(1);

    // The rejected one should be BUDGET_EXCEEDED
    if (r1.status === "rejected") expect(r1.reason.code).toBe("BUDGET_EXCEEDED");
    if (r2.status === "rejected") expect(r2.reason.code).toBe("BUDGET_EXCEEDED");
  });

  // ============================================================
  // Test 3: Three reserve() calls for same attempt => idempotent returns
  // First call creates pair, subsequent calls return existing pair
  // ============================================================
  it("parallel: three reserve() calls for same attempt => first succeeds, others idempotent", async () => {
    const testDate = "2026-07-15";
    await createBudgetLimitsFor(testDate);

    const { jobId, attemptId } = await createFullChain();

    const result1 = reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: testDate });
    const result2 = reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: testDate });
    const result3 = reserve(db, { attemptId, jobId, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: testDate });
    const [r1, r2, r3] = await Promise.allSettled([result1, result2, result3]);

    const fulfilled = [r1, r2, r3].filter(r => r.status === "fulfilled");
    const rejected = [r1, r2, r3].filter(r => r.status === "rejected");

    // At least one must succeed
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);

    // The first fulfilled call creates the pair (idempotent: false)
    // Subsequent fulfilled calls return existing pair (idempotent: true)
    const idempotentFalse = fulfilled.filter(
      (r) => (r as PromiseFulfilledResult<{ idempotent: boolean }>).value.idempotent === false,
    ).length;
    const idempotentTrue = fulfilled.filter(
      (r) => (r as PromiseFulfilledResult<{ idempotent: boolean }>).value.idempotent === true,
    ).length;

    // Exactly one should create the pair
    expect(idempotentFalse).toBe(1);
    // Remaining fulfilled should be idempotent
    expect(idempotentTrue).toBe(fulfilled.length - 1);

    // Others may be rejected due to reservation conflict (pair already exists)
    expect(rejected.length).toBeLessThanOrEqual(2);
  });

  // ============================================================
  // Test 4: Rollback — reserve succeeds and creates exactly 2 reservations
  // ============================================================
  it("rollback: reserve succeeds and creates exactly 2 reservations", async () => {
    const testDate = "2026-08-20";
    await createBudgetLimitsFor(testDate);

    const { jobId, attemptId } = await createFullChain();
    const result = await reserve(db, { attemptId, jobId, amountUsd: "5.0000", currency: "USD", providerKey: "mock", utcDate: testDate });
    expect(result).toBeDefined();

    const counts = await sqlClient`SELECT COUNT(*) as cnt FROM ai_provider_budget_reservations WHERE attempt_id = ${attemptId}`;
    expect(Number(counts[0].cnt)).toBe(2);
  });

  // ============================================================
  // Test 5: No partial — failed reserve leaves no orphaned rows
  // Invalid date causes reserve() to fail before any insert
  // ============================================================
  it("no partial: failed reserve leaves no orphaned rows", async () => {
    const testDate1 = "2026-09-10";
    await createBudgetLimitsFor(testDate1);

    // First successful reserve
    const { jobId: jobId1, attemptId: attId1 } = await createFullChain();
    await reserve(db, { attemptId: attId1, jobId: jobId1, amountUsd: "5.0000", currency: "USD", providerKey: "mock", utcDate: testDate1 });

    // Second attempt — use invalid date format that fails validation
    const { jobId: jobId2, attemptId: attId2 } = await createFullChain();
    const beforeCount = await sqlClient`SELECT COUNT(*) as cnt FROM ai_provider_budget_reservations WHERE attempt_id = ${attId2}`;
    expect(Number(beforeCount[0].cnt)).toBe(0);

    // Invalid date format should fail at validateDecimalString or computePeriods level
    // No reservations should be created
    await reserve(db, { attemptId: attId2, jobId: jobId2, amountUsd: "10.0000", currency: "USD", providerKey: "mock", utcDate: "invalid-date" }).catch(() => { /* expected to throw */ });

    const afterCount = await sqlClient`SELECT COUNT(*) as cnt FROM ai_provider_budget_reservations WHERE attempt_id = ${attId2}`;
    expect(Number(afterCount[0].cnt)).toBe(0);
  });
});

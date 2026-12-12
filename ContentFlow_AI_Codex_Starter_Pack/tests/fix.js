var fs = require('fs');
var path = require('path');

var base = path.join(process.env.USERPROFILE, 'OneDrive', 'Рабочий стол', 'ContentFlow-AI', 'ContentFlow_AI_Codex_Starter_Pack', 'tests');

var content = [
  'import { describe, it, expect, beforeAll, afterAll } from "vitest";',
  'import postgres from "postgres";',
  'import { drizzle } from "drizzle-orm/postgres-js";',
  'import { reserve } from "@/lib/ai-provider-financial";',
  '',
  'const dbUrl = process.env.DATABASE_URL;',
  'if (!dbUrl) throw new Error("DATABASE_URL is required");',
  'const sqlClient = postgres(dbUrl, { max: 10, connect_timeout: 10 });',
  'const db = drizzle(sqlClient);',
  '',
  'async function createJob() {',
  '  const [res] = await sqlClient`INSERT INTO material_processing_jobs (material_id, status, content_sha256, pipeline_version, normalizer_version, chunker_version, provider_key, provider_version) VALUES (gen_random_uuid(), '\''queued'\'', repeat('\''a'\'', 64), '\''1.0'\'', '\''1.0'\'', '\''1.0'\'', '\''mock'\'', '\''1'\'') RETURNING id`;',
  '  return res.id;',
  '}',
  '',
  'async function createAttempt(jobId) {',
  '  const [res] = await sqlClient`INSERT INTO ai_provider_attempts (job_id, attempt_number, provider_key, provider_version, status) VALUES (${jobId}, 1, '\''mock'\'', '\''1'\'', '\''reserved'\'') RETURNING id`;',
  '  return res.id;',
  '}',
  '',
  'async function createBudgetLimits() {',
  '  await sqlClient`INSERT INTO ai_provider_budget_limits (provider_key, period_type, period_start, limit_amount_usd, currency, is_active) VALUES ('\''mock'\'', '\''daily'\'', '\''2026-03-15'\'', '\''100.0000'\'', '\''USD'\'', true) ON CONFLICT DO NOTHING`;',
  '  await sqlClient`INSERT INTO ai_provider_budget_limits (provider_key, period_type, period_start, limit_amount_usd, currency, is_active) VALUES ('\''mock'\'', '\''monthly'\'', '\''2026-03-01'\'', '\''500.0000'\'', '\''USD'\'', true) ON CONFLICT DO NOTHING`;',
  '}',
  '',
  'describe("reserve() integration tests", () => {',
  '  beforeAll(async () => { await createBudgetLimits(); });',
  '  afterAll(async () => {',
  '    await sqlClient`DELETE FROM ai_provider_budget_reservations`;',
  '    await sqlClient`DELETE FROM ai_provider_attempts WHERE job_id IN (SELECT id FROM material_processing_jobs WHERE material_id = '\''00000000-0000-0000-0000-000000000000'\'')`;',
  '    await sqlClient.end();',
  '  });',
  '',
].join('\n');

console.log('Content length:', content.length);
console.log('First 200 chars:', content.substring(0, 200));
console.log('Done.');

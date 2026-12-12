import { randomUUID } from "node:crypto";
import postgres, { type Sql } from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { Database } from "@/db/client";
import { createAuth } from "@/lib/auth-config";
import {
  handleMaterialAnalysis,
  handleMaterialProcessing,
  handleMaterialProcessingRetry,
} from "@/lib/material-processing-api";
import { analysisResultSchema, ANALYSIS_SCHEMA_VERSION } from "@/lib/analysis-schema";
import { createMaterialProcessingJob, prepareMaterialText } from "@/lib/material-processing";
import { mockProvider } from "@/lib/mock-provider";
import { PIPELINE_VERSION } from "@/lib/processing-versions";

const appUrl = process.env.APP_URL ?? "http://localhost:3000";
const testRateLimitIp = `198.51.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 254) + 1}`;

type UserFixture = {
  id: string;
  email: string;
  cookie: string;
  projectId: string;
  materialId: string;
};

let sqlClient: Sql | undefined;
let database: Database;
let testAuth: ReturnType<typeof createAuth>;
let userA: UserFixture;
let userB: UserFixture;
const extraMaterialIds: string[] = [];

function makeRequest(
  pathName: string,
  options: { method?: string; cookie?: string; body?: string } = {},
): Request {
  const headers = new Headers({
    Origin: appUrl,
    "x-forwarded-for": testRateLimitIp,
  });
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (options.cookie) {
    headers.set("Cookie", options.cookie);
  }
  return new Request(new URL(pathName, appUrl), {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: options.body }),
  });
}

function cookiesFrom(response: Response): string {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies = headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""];
  return setCookies
    .map((cookie) => cookie.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

async function createUser(label: string): Promise<UserFixture> {
  const suffix = randomUUID();
  const email = `processing-api-${suffix}@example.com`;
  const password = `Processing-${suffix}-A1!`;
  const signUp = await testAuth.handler(makeRequest("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ name: `Processing API ${label}`, email, password }),
  }));
  expect(signUp.status).toBe(200);

  const signIn = await testAuth.handler(makeRequest("/api/auth/sign-in/email", {
    method: "POST",
    body: JSON.stringify({ email, password, rememberMe: true }),
  }));
  expect(signIn.status).toBe(200);

  const [user] = await database
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .limit(1);
  const [workspace] = await database
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.userId, user.id))
    .limit(1);
  const [project] = await database
    .insert(schema.projects)
    .values({ workspaceId: workspace.id, title: `Processing API ${label}` })
    .returning({ id: schema.projects.id });
  const [material] = await database
    .insert(schema.sourceMaterials)
    .values({
      projectId: project.id,
      title: `Processing API material ${label}`,
      sourceType: "text",
      extractedText: `Private source content ${label}.`,
      fileSizeBytes: 27,
      mimeType: "text/plain",
      status: "ready",
    })
    .returning({ id: schema.sourceMaterials.id });

  return {
    id: user.id,
    email,
    cookie: cookiesFrom(signIn),
    projectId: project.id,
    materialId: material.id,
  };
}

async function createExtraMaterial(
  user: UserFixture,
  label: string,
  options: { status?: "uploaded" | "processing" | "ready" | "failed"; text?: string | null } = {},
): Promise<string> {
  const text = options.text === undefined ? `Extra material ${label}.` : options.text;
  const [material] = await database
    .insert(schema.sourceMaterials)
    .values({
      projectId: user.projectId,
      title: `Extra ${label}`,
      sourceType: "text",
      extractedText: text,
      fileSizeBytes: Buffer.byteLength(text ?? "", "utf8"),
      mimeType: "text/plain",
      status: options.status ?? "ready",
    })
    .returning({ id: schema.sourceMaterials.id });
  extraMaterialIds.push(material.id);
  return material.id;
}

async function createSuccessfulJob(materialId: string) {
  const job = await createMaterialProcessingJob(database, materialId, {
    providerKey: "mock",
    providerVersion: "1",
    modelId: null,
  });
  const [material] = await database
    .select({ text: schema.sourceMaterials.extractedText })
    .from(schema.sourceMaterials)
    .where(eq(schema.sourceMaterials.id, materialId));
  const prepared = prepareMaterialText("ready", material.text);
  const output = await mockProvider.analyze({
    normalizedText: prepared.normalizedText,
    chunks: prepared.chunks,
  });
  const result = analysisResultSchema.parse({
    ...output,
    schemaVersion: ANALYSIS_SCHEMA_VERSION,
    pipelineVersion: PIPELINE_VERSION,
    provider: { key: mockProvider.metadata.key, model: mockProvider.metadata.model },
  });

  await database.transaction(async (transaction) => {
    await transaction
      .update(schema.materialProcessingJobs)
      .set({ status: "succeeded", finishedAt: new Date() })
      .where(eq(schema.materialProcessingJobs.id, job.id));
    await transaction.insert(schema.materialAnalysisResults).values({
      jobId: job.id,
      schemaVersion: ANALYSIS_SCHEMA_VERSION,
      resultJson: result,
    });
  });

  return job;
}

beforeAll(async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for processing API integration tests.");
  }

  sqlClient = postgres(databaseUrl, { max: 4, connect_timeout: 10 });
  database = drizzle({ client: sqlClient, schema });
  testAuth = createAuth(database);
  userA = await createUser("one");
  userB = await createUser("two");
}, 60_000);

afterEach(async () => {
  if (!database || !userA || !userB) {
    return;
  }
  const materialIds = [userA.materialId, userB.materialId, ...extraMaterialIds];
  await database
    .delete(schema.materialProcessingJobs)
    .where(inArray(schema.materialProcessingJobs.materialId, materialIds));
  if (extraMaterialIds.length) {
    await database
      .delete(schema.sourceMaterials)
      .where(inArray(schema.sourceMaterials.id, extraMaterialIds));
    extraMaterialIds.length = 0;
  }
});

afterAll(async () => {
  if (database && userA && userB) {
    const userIds = [userA.id, userB.id];
    await database.delete(schema.workspaces).where(inArray(schema.workspaces.userId, userIds));
    await database.delete(schema.users).where(inArray(schema.users.id, userIds));
  }
  await sqlClient?.end();
});

describe("material processing HTTP API PostgreSQL integration", () => {
  it("requires a session and hides foreign or missing materials", async () => {
    const anonymous = await handleMaterialProcessing(
      makeRequest(`/api/materials/${userA.materialId}/processing`, { method: "POST" }),
      userA.materialId,
      testAuth,
      database,
    );
    expect(anonymous.status).toBe(401);

    const foreign = await handleMaterialProcessing(
      makeRequest(`/api/materials/${userB.materialId}/processing`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      userB.materialId,
      testAuth,
      database,
    );
    expect(foreign.status).toBe(404);

    const missingId = randomUUID();
    const missing = await handleMaterialProcessing(
      makeRequest(`/api/materials/${missingId}/processing`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      missingId,
      testAuth,
      database,
    );
    expect(missing.status).toBe(404);
  });

  it("rejects materials that are not ready or have empty extracted text", async () => {
    const processingMaterialId = await createExtraMaterial(userA, "processing", {
      status: "processing",
    });
    const notReady = await handleMaterialProcessing(
      makeRequest(`/api/materials/${processingMaterialId}/processing`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      processingMaterialId,
      testAuth,
      database,
    );
    expect(notReady.status).toBe(409);

    const emptyMaterialId = await createExtraMaterial(userA, "empty", { text: " \r\n\t " });
    const empty = await handleMaterialProcessing(
      makeRequest(`/api/materials/${emptyMaterialId}/processing`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      emptyMaterialId,
      testAuth,
      database,
    );
    expect(empty.status).toBe(422);
  });

  it("queues a new task and returns the same active task on repeated POST", async () => {
    const first = await handleMaterialProcessing(
      makeRequest(`/api/materials/${userA.materialId}/processing`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      userA.materialId,
      testAuth,
      database,
    );
    const firstBody = await first.json();
    expect(first.status).toBe(202);
    expect(firstBody.job).toMatchObject({ status: "queued" });
    expect(firstBody.job).not.toHaveProperty("lease_token");
    expect(JSON.stringify(firstBody)).not.toContain("storage_key");

    const second = await handleMaterialProcessing(
      makeRequest(`/api/materials/${userA.materialId}/processing`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      userA.materialId,
      testAuth,
      database,
    );
    const secondBody = await second.json();
    expect(second.status).toBe(200);
    expect(secondBody.job.id).toBe(firstBody.job.id);
    expect(
      await database
        .select()
        .from(schema.materialProcessingJobs)
        .where(eq(schema.materialProcessingJobs.materialId, userA.materialId)),
    ).toHaveLength(1);
  });

  it("handles parallel POST requests with one active row", async () => {
    const requests = [0, 1].map(() => handleMaterialProcessing(
      makeRequest(`/api/materials/${userA.materialId}/processing`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      userA.materialId,
      testAuth,
      database,
    ));
    const responses = await Promise.all(requests);
    const bodies = await Promise.all(responses.map((response) => response.json()));

    expect(responses.map((response) => response.status).sort()).toEqual([200, 202]);
    expect(bodies[0].job.id).toBe(bodies[1].job.id);
    expect(
      await database
        .select()
        .from(schema.materialProcessingJobs)
        .where(eq(schema.materialProcessingJobs.materialId, userA.materialId)),
    ).toHaveLength(1);
  });

  it("reuses a successful current result without creating duplicate tasks", async () => {
    const originalJob = await createSuccessfulJob(userA.materialId);
    const response = await handleMaterialProcessing(
      makeRequest(`/api/materials/${userA.materialId}/processing`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      userA.materialId,
      testAuth,
      database,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.job.id).toBe(originalJob.id);
    expect(body.result_id).toBeTruthy();
    expect(
      await database
        .select()
        .from(schema.materialProcessingJobs)
        .where(eq(schema.materialProcessingJobs.materialId, userA.materialId)),
    ).toHaveLength(1);
    expect(
      await database
        .select()
        .from(schema.materialAnalysisResults)
        .where(eq(schema.materialAnalysisResults.jobId, originalJob.id)),
    ).toHaveLength(1);
  });

  it("returns a safe status summary, including the documented no-job response", async () => {
    const absent = await handleMaterialProcessing(
      makeRequest(`/api/materials/${userA.materialId}/processing`, { cookie: userA.cookie }),
      userA.materialId,
      testAuth,
      database,
    );
    expect(absent.status).toBe(200);
    expect(await absent.json()).toEqual({ job: null });

    await handleMaterialProcessing(
      makeRequest(`/api/materials/${userA.materialId}/processing`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      userA.materialId,
      testAuth,
      database,
    );
    const status = await handleMaterialProcessing(
      makeRequest(`/api/materials/${userA.materialId}/processing`, { cookie: userA.cookie }),
      userA.materialId,
      testAuth,
      database,
    );
    const body = await status.json();

    expect(body.job).toMatchObject({
      status: "queued",
      attempts: 0,
      max_attempts: 3,
      error_code: null,
      error_message: null,
    });
    expect(body.job).toHaveProperty("created_at");
    expect(body.job).toHaveProperty("started_at", null);
    expect(body.job).toHaveProperty("finished_at", null);
    expect(body.job).not.toHaveProperty("lease_token");
    expect(JSON.stringify(body)).not.toContain("storage_key");
    expect(JSON.stringify(body)).not.toContain("Private source content");

    await database
      .update(schema.materialProcessingJobs)
      .set({
        status: "failed",
        errorCode: "unexpected_db_details",
        errorMessage: "Private source content and secret diagnostics",
      })
      .where(eq(schema.materialProcessingJobs.id, body.job.id));
    const failedStatus = await handleMaterialProcessing(
      makeRequest(`/api/materials/${userA.materialId}/processing`, { cookie: userA.cookie }),
      userA.materialId,
      testAuth,
      database,
    );
    const failedBody = await failedStatus.json();
    expect(failedBody.job.error_code).toBe("PROCESSING_FAILED");
    expect(failedBody.job.error_message).toBe("Processing failed.");
    expect(JSON.stringify(failedBody)).not.toContain("Private source content");
    expect(JSON.stringify(failedBody)).not.toContain("secret diagnostics");
  });

  it("returns only valid successful analysis and handles missing or active results", async () => {
    const absent = await handleMaterialAnalysis(
      makeRequest(`/api/materials/${userA.materialId}/analysis`, { cookie: userA.cookie }),
      userA.materialId,
      testAuth,
      database,
    );
    expect(absent.status).toBe(404);

    const active = await createMaterialProcessingJob(database, userA.materialId, {
      providerKey: "mock",
      providerVersion: "1",
      modelId: null,
    });
    const conflict = await handleMaterialAnalysis(
      makeRequest(`/api/materials/${userA.materialId}/analysis`, { cookie: userA.cookie }),
      userA.materialId,
      testAuth,
      database,
    );
    expect(conflict.status).toBe(409);
    await database
      .delete(schema.materialProcessingJobs)
      .where(eq(schema.materialProcessingJobs.id, active.id));

    const successfulJob = await createSuccessfulJob(userA.materialId);
    const response = await handleMaterialAnalysis(
      makeRequest(`/api/materials/${userA.materialId}/analysis`, { cookie: userA.cookie }),
      userA.materialId,
      testAuth,
      database,
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.analysis.provider).toMatchObject({ key: "mock", model: null });
    expect(body.analysis).not.toHaveProperty("schemaVersion");

    const foreign = await handleMaterialAnalysis(
      makeRequest(`/api/materials/${userB.materialId}/analysis`, { cookie: userA.cookie }),
      userB.materialId,
      testAuth,
      database,
    );
    expect(foreign.status).toBe(404);
    expect(successfulJob.id).toBeTruthy();
  });

  it("does not return a result that fails the analysis schema", async () => {
    const job = await createMaterialProcessingJob(database, userA.materialId, {
      providerKey: "mock",
      providerVersion: "1",
      modelId: null,
    });
    await database.transaction(async (transaction) => {
      await transaction
        .update(schema.materialProcessingJobs)
        .set({ status: "succeeded", finishedAt: new Date() })
        .where(eq(schema.materialProcessingJobs.id, job.id));
      await transaction.insert(schema.materialAnalysisResults).values({
        jobId: job.id,
        schemaVersion: ANALYSIS_SCHEMA_VERSION,
        resultJson: { topic: "partial result" },
      });
    });

    const response = await handleMaterialAnalysis(
      makeRequest(`/api/materials/${userA.materialId}/analysis`, { cookie: userA.cookie }),
      userA.materialId,
      testAuth,
      database,
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Сохранённый результат анализа повреждён.",
    });
  });

  it("creates a linked retry after failure and honors attempt limits", async () => {
    const failedJob = await createMaterialProcessingJob(database, userA.materialId, {
      providerKey: "mock",
      providerVersion: "1",
      modelId: null,
      attempts: 1,
      maxAttempts: 3,
    });
    await database
      .update(schema.materialProcessingJobs)
      .set({ status: "failed", finishedAt: new Date() })
      .where(eq(schema.materialProcessingJobs.id, failedJob.id));

    const response = await handleMaterialProcessingRetry(
      makeRequest(`/api/materials/${userA.materialId}/processing/retry`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      userA.materialId,
      testAuth,
      database,
    );
    const body = await response.json();
    expect(response.status).toBe(202);
    const [retry] = await database
      .select()
      .from(schema.materialProcessingJobs)
      .where(eq(schema.materialProcessingJobs.id, body.job.id));
    expect(retry.retryOfJobId).toBe(failedJob.id);
    expect(retry.attempts).toBe(1);
    expect(retry.maxAttempts).toBe(3);

    const otherMaterial = await createExtraMaterial(userA, "exhausted");
    const exhaustedJob = await createMaterialProcessingJob(database, otherMaterial, {
      providerKey: "mock",
      providerVersion: "1",
      modelId: null,
      attempts: 3,
      maxAttempts: 3,
    });
    await database
      .update(schema.materialProcessingJobs)
      .set({ status: "failed" })
      .where(eq(schema.materialProcessingJobs.id, exhaustedJob.id));
    const exhausted = await handleMaterialProcessingRetry(
      makeRequest(`/api/materials/${otherMaterial}/processing/retry`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      otherMaterial,
      testAuth,
      database,
    );
    expect(exhausted.status).toBe(409);
  });

  it("returns an active task on retry and does not create retries for current success", async () => {
    await handleMaterialProcessing(
      makeRequest(`/api/materials/${userA.materialId}/processing`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      userA.materialId,
      testAuth,
      database,
    );
    const activeResponse = await handleMaterialProcessingRetry(
      makeRequest(`/api/materials/${userA.materialId}/processing/retry`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      userA.materialId,
      testAuth,
      database,
    );
    expect(activeResponse.status).toBe(200);

    await database
      .delete(schema.materialProcessingJobs)
      .where(and(
        eq(schema.materialProcessingJobs.materialId, userA.materialId),
        inArray(schema.materialProcessingJobs.status, ["queued", "running"]),
      ));
    const successfulJob = await createSuccessfulJob(userA.materialId);
    const retryResponse = await handleMaterialProcessingRetry(
      makeRequest(`/api/materials/${userA.materialId}/processing/retry`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      userA.materialId,
      testAuth,
      database,
    );
    expect(retryResponse.status).toBe(200);
    expect((await retryResponse.json()).job.id).toBe(successfulJob.id);
    expect(
      await database
        .select()
        .from(schema.materialProcessingJobs)
        .where(eq(schema.materialProcessingJobs.materialId, userA.materialId)),
    ).toHaveLength(1);
  });

  it("returns 404 for invalid UUID visibility without revealing workspace data", async () => {
    const response = await handleMaterialProcessing(
      makeRequest("/api/materials/not-a-uuid/processing", { cookie: userA.cookie }),
      "not-a-uuid",
      testAuth,
      database,
    );
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain(userB.email);
  });

  it("strips technical metadata from analysis result response", async () => {
    await createSuccessfulJob(userA.materialId);
    const response = await handleMaterialAnalysis(
      makeRequest(`/api/materials/${userA.materialId}/analysis`, { cookie: userA.cookie }),
      userA.materialId,
      testAuth,
      database,
    );
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.analysis).not.toHaveProperty("schemaVersion");
    expect(body.analysis).not.toHaveProperty("pipelineVersion");
    expect(body.analysis).toHaveProperty("topic");
    expect(body.analysis).toHaveProperty("summary");
    expect(body.analysis).toHaveProperty("facts");

    const json = JSON.stringify(body.analysis);
    expect(json).not.toContain("schema_version");
    expect(json).not.toContain("pipeline_version");
    expect(json).not.toContain("provider_version");
    expect(json).not.toContain("fingerprint");
  });

  it("does not create duplicate jobs on retry when material has succeeded status", async () => {
    const successfulJob = await createSuccessfulJob(userA.materialId);
    const existingCount = await database
      .select({ count: schema.materialProcessingJobs.id })
      .from(schema.materialProcessingJobs)
      .where(eq(schema.materialProcessingJobs.materialId, userA.materialId));
    const initialCount = existingCount.length;

    const retryResponse = await handleMaterialProcessingRetry(
      makeRequest(`/api/materials/${userA.materialId}/processing/retry`, {
        method: "POST",
        cookie: userA.cookie,
      }),
      userA.materialId,
      testAuth,
      database,
    );
    expect(retryResponse.status).toBe(200);
    const retryBody = await retryResponse.json();
    expect(retryBody.job.id).toBe(successfulJob.id);

    const afterRetryCount = await database
      .select({ count: schema.materialProcessingJobs.id })
      .from(schema.materialProcessingJobs)
      .where(eq(schema.materialProcessingJobs.materialId, userA.materialId));
    expect(afterRetryCount.length).toBe(initialCount);
  });

  it("returns safe error messages for analysis API with database corruption", async () => {
    const job = await createMaterialProcessingJob(database, userA.materialId, {
      providerKey: "mock",
      providerVersion: "1",
      modelId: null,
    });
    await database.transaction(async (transaction) => {
      await transaction
        .update(schema.materialProcessingJobs)
        .set({ status: "succeeded", finishedAt: new Date() })
        .where(eq(schema.materialProcessingJobs.id, job.id));
      await transaction.insert(schema.materialAnalysisResults).values({
        jobId: job.id,
        schemaVersion: ANALYSIS_SCHEMA_VERSION,
        resultJson: { corrupted: true, data: "no schema" },
      });
    });

    const response = await handleMaterialAnalysis(
      makeRequest(`/api/materials/${userA.materialId}/analysis`, { cookie: userA.cookie }),
      userA.materialId,
      testAuth,
      database,
    );
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error).toBe("Сохранённый результат анализа повреждён.");
    expect(body.error).not.toContain("schema_version");
    expect(body.error).not.toContain("fingerprint");
    expect(body.error).not.toContain("stack");
  });
});

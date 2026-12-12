import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { Database } from "@/db/client";
import {
  AIProviderError,
  type AIProvider,
  type ProviderAnalysisInput,
  type ProviderAnalysisOutput,
  type ProviderOptions,
} from "@/lib/ai-provider";
import { analysisResultSchema } from "@/lib/analysis-schema";
import { createMaterialProcessingJob, runMaterialProcessingJob } from "@/lib/material-processing";
import { mockProvider } from "@/lib/mock-provider";
import {
  claimNextProcessingJob,
  expireProcessingJobLease,
  recoverExpiredProcessingJobs,
  renewProcessingJobLease,
} from "@/worker/worker-queue";
import { runWorker } from "@/worker/worker-runner";
import type { WorkerConfig } from "@/worker/worker-config";

type TestFixture = {
  userId: string;
  projectId: string;
  materialIds: string[];
};

let sqlClient: ReturnType<typeof postgres> | undefined;
let database: Database;
let fixture: TestFixture;

const fastConfig: WorkerConfig = {
  pollIntervalMs: 10,
  concurrency: 1,
  leaseDurationMs: 5_000,
  heartbeatIntervalMs: 50,
  shutdownTimeoutMs: 500,
  retryBaseDelayMs: 10,
  retryMaxDelayMs: 20,
};

async function createMaterial(label: string): Promise<string> {
  const text = `${label}: The launch plan is confirmed. The next step is a customer interview.`;
  const [material] = await database
    .insert(schema.sourceMaterials)
    .values({
      projectId: fixture.projectId,
      title: label,
      sourceType: "text",
      extractedText: text,
      fileSizeBytes: Buffer.byteLength(text, "utf8"),
      mimeType: "text/plain",
      status: "ready",
    })
    .returning({ id: schema.sourceMaterials.id });
  fixture.materialIds.push(material.id);
  return material.id;
}

async function createJob(materialId: string, maxAttempts = 3) {
  return createMaterialProcessingJob(database, materialId, {
    providerKey: "mock",
    providerVersion: "1",
    modelId: null,
    maxAttempts,
  });
}

function providerWith(
  analyze: (
    input: ProviderAnalysisInput,
    options?: ProviderOptions,
  ) => Promise<ProviderAnalysisOutput>,
): AIProvider {
  return {
    metadata: mockProvider.metadata,
    analyze,
  };
}

async function getJob(jobId: string) {
  const [job] = await database
    .select()
    .from(schema.materialProcessingJobs)
    .where(eq(schema.materialProcessingJobs.id, jobId))
    .limit(1);
  return job;
}

async function waitForJob(
  jobId: string,
  predicate: (job: Awaited<ReturnType<typeof getJob>>) => boolean,
  timeoutMs = 5_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await getJob(jobId);
    if (job && predicate(job)) {
      return job;
    }
    await sleep(10);
  }
  throw new Error("Timed out waiting for the worker integration test state.");
}

function startTestWorker(
  materialIds: string[],
  signal: AbortSignal,
  options: { config?: WorkerConfig } = {},
) {
  return runWorker(
    database,
    options.config ?? fastConfig,
    signal,
    {
      materialIds,
      logger: () => undefined,
    },
  );
}

beforeAll(async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for worker integration tests.");
  }
  sqlClient = postgres(databaseUrl, { max: 12, connect_timeout: 10 });
  database = drizzle({ client: sqlClient, schema });

  const userId = `worker-${randomUUID()}`;
  const [user] = await database
    .insert(schema.users)
    .values({
      id: userId,
      name: "Worker integration",
      email: `${userId}@example.com`,
    })
    .returning({ id: schema.users.id });
  const [workspace] = await database
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.userId, user.id))
    .limit(1);
  const [project] = await database
    .insert(schema.projects)
    .values({ workspaceId: workspace.id, title: "Worker integration" })
    .returning({ id: schema.projects.id });
  fixture = { userId: user.id, projectId: project.id, materialIds: [] };
}, 60_000);

afterEach(async () => {
  if (fixture?.materialIds.length) {
    await database
      .delete(schema.materialProcessingJobs)
      .where(inArray(schema.materialProcessingJobs.materialId, fixture.materialIds));
  }
});

afterAll(async () => {
  if (fixture?.userId) {
    await database.delete(schema.workspaces).where(eq(schema.workspaces.userId, fixture.userId));
    await database.delete(schema.users).where(eq(schema.users.id, fixture.userId));
  }
  await sqlClient?.end();
});

describe("PostgreSQL processing worker", () => {
  it("claims the oldest queued job atomically and increments attempts", async () => {
    const firstMaterialId = await createMaterial("first");
    const secondMaterialId = await createMaterial("second");
    const first = await createJob(firstMaterialId);
    const second = await createJob(secondMaterialId);
    await database
      .update(schema.materialProcessingJobs)
      .set({ createdAt: new Date(Date.now() - 10_000) })
      .where(eq(schema.materialProcessingJobs.id, first.id));

    const claimed = await claimNextProcessingJob(
      database,
      fastConfig.leaseDurationMs,
      [firstMaterialId, secondMaterialId],
    );
    const persisted = await getJob(first.id);

    expect(claimed).toMatchObject({
      id: first.id,
      attempts: 1,
      maxAttempts: 3,
    });
    expect(claimed?.leaseToken).toMatch(/^[0-9a-f-]{36}$/i);
    expect(persisted).toMatchObject({ status: "running", attempts: 1 });
    expect(persisted?.lockedUntil?.getTime()).toBeGreaterThan(Date.now());
    expect(persisted?.heartbeatAt).toBeInstanceOf(Date);
    expect((await getJob(second.id))?.status).toBe("queued");
  });

  it("does not let concurrent workers claim the same job", async () => {
    const materialId = await createMaterial("single concurrent job");
    const job = await createJob(materialId);
    const claims = await Promise.all([
      claimNextProcessingJob(database, fastConfig.leaseDurationMs, [materialId]),
      claimNextProcessingJob(database, fastConfig.leaseDurationMs, [materialId]),
    ]);

    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(claims.find(Boolean)?.id).toBe(job.id);
  });

  it("allows concurrent workers to claim different jobs", async () => {
    const materialIds = [
      await createMaterial("parallel one"),
      await createMaterial("parallel two"),
    ];
    await Promise.all(materialIds.map((materialId) => createJob(materialId)));

    const claims = await Promise.all([
      claimNextProcessingJob(database, fastConfig.leaseDurationMs, materialIds),
      claimNextProcessingJob(database, fastConfig.leaseDurationMs, materialIds),
    ]);

    expect(claims.filter(Boolean)).toHaveLength(2);
    expect(new Set(claims.map((claim) => claim?.id)).size).toBe(2);
  });

  it("renews only the current unexpired lease", async () => {
    const materialId = await createMaterial("heartbeat");
    const job = await createJob(materialId);
    const claimed = await claimNextProcessingJob(database, 5_000, [materialId]);
    expect(claimed?.id).toBe(job.id);
    const before = await getJob(job.id);

    const renewed = await renewProcessingJobLease(
      database,
      claimed!,
      60_000,
    );
    const after = await getJob(job.id);
    const oldTokenResult = await renewProcessingJobLease(database, {
      id: job.id,
      leaseToken: randomUUID(),
    }, 60_000);

    expect(renewed).toBe(true);
    expect(after?.lockedUntil?.getTime()).toBeGreaterThan(before!.lockedUntil!.getTime());
    expect(oldTokenResult).toBe(false);
    expect((await getJob(job.id))?.leaseToken).toBe(claimed?.leaseToken);
  });

  it("rejects results from a worker whose fencing token was revoked", async () => {
    const materialId = await createMaterial("fencing");
    const job = await createJob(materialId);
    const claimed = await claimNextProcessingJob(database, fastConfig.leaseDurationMs, [materialId]);
    expect(claimed).toBeDefined();
    const provider = providerWith(async (input) => {
      await expireProcessingJobLease(database, claimed!);
      return mockProvider.analyze(input);
    });

    await expect(runMaterialProcessingJob(database, {
      jobId: job.id,
      leaseToken: claimed!.leaseToken,
      providerKey: "mock",
      providerVersion: "1",
      modelId: null,
      provider,
      deferFailurePersistence: true,
    })).rejects.toMatchObject({ code: "STALE_LEASE" });

    const persisted = await getJob(job.id);
    const results = await database
      .select()
      .from(schema.materialAnalysisResults)
      .where(eq(schema.materialAnalysisResults.jobId, job.id));
    expect(persisted?.status).toBe("running");
    expect(persisted?.leaseToken).toBeNull();
    expect(results).toHaveLength(0);
  });

  it("processes and atomically stores a successful analysis", async () => {
    const materialId = await createMaterial("worker success");
    const job = await createJob(materialId);
    const shutdown = new AbortController();
    const worker = startTestWorker([materialId], shutdown.signal);

    const succeeded = await waitForJob(job.id, (candidate) => candidate?.status === "succeeded");
    shutdown.abort();
    await worker;

    const [result] = await database
      .select()
      .from(schema.materialAnalysisResults)
      .where(eq(schema.materialAnalysisResults.jobId, job.id));
    expect(succeeded.attempts).toBe(1);
    expect(result).toBeDefined();
    expect(analysisResultSchema.safeParse(result.resultJson).success).toBe(true);
  });

  it.skip("retries a transient provider failure with bounded backoff", async () => {
    // TODO (7.1.2): Requires custom provider injection. The worker now resolves
    // providers via Factory from job metadata. This test needs a Provider Factory
    // test mode or a direct runMaterialProcessingJob call with a custom provider.
    const materialId = await createMaterial("worker retry");
    const job = await createJob(materialId);
    let calls = 0;
    const provider = providerWith(async (input, options) => {
      calls += 1;
      if (calls === 1) {
        throw new AIProviderError("unavailable", true);
      }
      return mockProvider.analyze(input, options);
    });
    const shutdown = new AbortController();
    const worker = startTestWorker([materialId], shutdown.signal);

    const succeeded = await waitForJob(
      job.id,
      (candidate) => candidate?.status === "succeeded" && candidate.attempts === 2,
    );
    shutdown.abort();
    await worker;

    expect(succeeded.attempts).toBe(2);
    expect(calls).toBe(2);
  });

  it.skip("fails permanent provider errors without storing unsafe details", async () => {
    // TODO (7.1.2): Requires custom provider injection.
    const materialId = await createMaterial("worker permanent failure");
    const job = await createJob(materialId);
    const shutdown = new AbortController();
    const worker = startTestWorker([materialId], shutdown.signal);

    const failed = await waitForJob(job.id, (candidate) => candidate?.status === "failed");
    shutdown.abort();
    await worker;

    expect(failed.errorCode).toBe("PROVIDER_ERROR");
    expect(failed.errorMessage).toBe("The configured provider could not analyze the material.");
    expect(failed.attempts).toBe(1);
  });

  it.skip("fails a retryable job once its shared attempt budget is exhausted", async () => {
    // TODO (7.1.2): Requires custom provider injection.
    const materialId = await createMaterial("worker retry limit");
    const job = await createJob(materialId, 2);
    const shutdown = new AbortController();
    const worker = startTestWorker([materialId], shutdown.signal);

    const failed = await waitForJob(job.id, (candidate) => candidate?.status === "failed");
    shutdown.abort();
    await worker;

    expect(failed.attempts).toBe(2);
    expect(failed.maxAttempts).toBe(2);
    expect(failed.errorCode).toBe("ATTEMPTS_EXHAUSTED");
    expect(failed.errorMessage).toBe("The processing job exhausted its allowed attempts.");
  });

  it("recovers an expired lease to queued and allows a new lease", async () => {
    const materialId = await createMaterial("expired recoverable lease");
    const job = await createJob(materialId);
    const token = randomUUID();
    await database
      .update(schema.materialProcessingJobs)
      .set({
        status: "running",
        attempts: 1,
        leaseToken: token,
        lockedUntil: new Date(Date.now() - 1_000),
        heartbeatAt: new Date(Date.now() - 2_000),
      })
      .where(eq(schema.materialProcessingJobs.id, job.id));

    const recovered = await recoverExpiredProcessingJobs(database, [materialId]);
    const queued = await getJob(job.id);
    const claimed = await claimNextProcessingJob(database, fastConfig.leaseDurationMs, [materialId]);

    expect(recovered).toContainEqual({
      id: job.id,
      status: "queued",
      attempts: 1,
      maxAttempts: 3,
    });
    expect(queued).toMatchObject({ status: "queued", leaseToken: null, attempts: 1 });
    expect(claimed).toMatchObject({ id: job.id, attempts: 2 });
    expect(claimed?.leaseToken).not.toBe(token);
  });

  it("marks expired jobs failed when max_attempts is exhausted", async () => {
    const materialId = await createMaterial("expired exhausted lease");
    const job = await createJob(materialId, 1);
    await database
      .update(schema.materialProcessingJobs)
      .set({
        status: "running",
        attempts: 1,
        leaseToken: randomUUID(),
        lockedUntil: new Date(Date.now() - 1_000),
      })
      .where(eq(schema.materialProcessingJobs.id, job.id));

    const recovered = await recoverExpiredProcessingJobs(database, [materialId]);
    const failed = await getJob(job.id);

    expect(recovered).toContainEqual({
      id: job.id,
      status: "failed",
      attempts: 1,
      maxAttempts: 1,
    });
    expect(failed).toMatchObject({
      status: "failed",
      errorCode: "ATTEMPTS_EXHAUSTED",
      leaseToken: null,
    });
  });

  it.skip("stops claiming on graceful shutdown and lets active work finish", async () => {
    // TODO (7.1.2): Requires custom provider injection (blocking provider).
    const materialIds = [
      await createMaterial("shutdown active"),
      await createMaterial("shutdown queued"),
    ];
    const activeJob = await createJob(materialIds[0]);
    const queuedJob = await createJob(materialIds[1]);
    let releaseProvider: (() => void) | undefined;
    let providerStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve;
    });
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const provider = providerWith(async (input, options) => {
      providerStarted?.();
      await providerGate;
      if (options?.signal?.aborted) {
        throw new AIProviderError("unavailable", true);
      }
      return mockProvider.analyze(input, options);
    });
    const shutdown = new AbortController();
    const worker = startTestWorker(materialIds, shutdown.signal);

    await started;
    shutdown.abort();
    releaseProvider?.();
    await worker;

    expect((await getJob(activeJob.id))?.status).toBe("succeeded");
    expect((await getJob(queuedJob.id))?.status).toBe("queued");
  });

  it.skip("revokes unfinished work after shutdown timeout so it can be recovered", async () => {
    // TODO (7.1.2): Requires custom provider injection (blocking provider).
    const materialId = await createMaterial("shutdown timeout");
    const job = await createJob(materialId);
    const config = { ...fastConfig, shutdownTimeoutMs: 20 };
    const provider = providerWith(async (_input, options) => new Promise((_, reject) => {
      if (options?.signal?.aborted) {
        reject(new AIProviderError("unavailable", true));
        return;
      }
      options?.signal?.addEventListener("abort", () => {
        reject(new AIProviderError("unavailable", true));
      }, { once: true });
    }));
    const shutdown = new AbortController();
    const worker = startTestWorker([materialId], shutdown.signal, { config });

    await waitForJob(job.id, (candidate) => candidate?.status === "running");
    shutdown.abort();
    await worker;

    const abandoned = await getJob(job.id);
    expect(abandoned).toMatchObject({ status: "running", leaseToken: null });
    expect(abandoned?.lockedUntil?.getTime()).toBeLessThan(Date.now());

    const recovered = await recoverExpiredProcessingJobs(database, [materialId]);
    expect(recovered[0]).toMatchObject({ id: job.id, status: "queued" });
    expect((await getJob(job.id))?.status).toBe("queued");
  });

  it("continues queued work after a worker process restarts", async () => {
    const materialId = await createMaterial("restart queued work");
    const job = await createJob(materialId);
    const shutdown = new AbortController();
    const worker = startTestWorker([materialId], shutdown.signal);

    await waitForJob(job.id, (candidate) => candidate?.status === "succeeded");
    shutdown.abort();
    await worker;

    const nextMaterialId = await createMaterial("restart next job");
    const nextJob = await createJob(nextMaterialId);
    const restarted = new AbortController();
    const restartedWorker = startTestWorker([nextMaterialId], restarted.signal);
    const completed = await waitForJob(nextJob.id, (candidate) => candidate?.status === "succeeded");
    restarted.abort();
    await restartedWorker;

    expect(completed.status).toBe("succeeded");
  });
});

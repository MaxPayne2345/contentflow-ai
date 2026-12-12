import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { Database } from "@/db/client";
import { AIProviderError, type AIProvider, type ProviderAnalysisInput, type ProviderAnalysisOutput } from "@/lib/ai-provider";
import {
  createMaterialProcessingJob,
  runMaterialProcessingJob,
} from "@/lib/material-processing";
import { mockProvider } from "@/lib/mock-provider";
import { normalizeText } from "@/lib/text-normalizer";
import { CHUNKER_VERSION, NORMALIZER_VERSION, PIPELINE_VERSION } from "@/lib/processing-versions";

type Fixture = {
  userId: string;
  projectId: string;
  materialId: string;
};

let sqlClient: ReturnType<typeof postgres> | undefined;
let database: Database;
let fixtureA: Fixture | undefined;
let fixtureB: Fixture | undefined;

async function createFixture(label: string, extractedText: string): Promise<Fixture> {
  const suffix = randomUUID();
  const [user] = await database
    .insert(schema.users)
    .values({
      id: `processing-${suffix}`,
      name: `Processing ${label}`,
      email: `processing-${suffix}@example.com`,
    })
    .returning({ id: schema.users.id });
  const [workspace] = await database
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.userId, user.id))
    .limit(1);
  const [project] = await database
    .insert(schema.projects)
    .values({ workspaceId: workspace.id, title: `Processing ${label}` })
    .returning({ id: schema.projects.id });
  const [material] = await database
    .insert(schema.sourceMaterials)
    .values({
      projectId: project.id,
      title: `Processing ${label}`,
      sourceType: "text",
      extractedText,
      fileSizeBytes: Buffer.byteLength(extractedText, "utf8"),
      mimeType: "text/plain",
      status: "ready",
    })
    .returning({ id: schema.sourceMaterials.id });

  return { userId: user.id, projectId: project.id, materialId: material.id };
}

async function createRunningJob(materialId: string) {
  const job = await createMaterialProcessingJob(database, materialId, {
    providerKey: "mock",
    providerVersion: "1",
    modelId: null,
  });
  const leaseToken = randomUUID();
  await database
    .update(schema.materialProcessingJobs)
    .set({
      status: "running",
      leaseToken,
      startedAt: new Date(),
      lockedUntil: new Date(Date.now() + 60_000),
    })
    .where(eq(schema.materialProcessingJobs.id, job.id));
  return { job, leaseToken };
}

function providerWith(
  analyze: (input: ProviderAnalysisInput) => Promise<ProviderAnalysisOutput>,
  version = mockProvider.metadata.version,
): AIProvider {
  return {
    metadata: { ...mockProvider.metadata, version },
    analyze,
  };
}

beforeAll(async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for material processing integration tests.");
  }

  sqlClient = postgres(databaseUrl, { max: 4, connect_timeout: 10 });
  database = drizzle({ client: sqlClient, schema });
  const longText = Array.from(
    { length: 140 },
    (_, index) => `  Launch note ${index} has a specific source sentence.  Next step ${index} is recorded.`,
  ).join("\r\n\r\n");
  fixtureA = await createFixture("one", `  Launch plan is confirmed.  \r\n\r\n${longText}`);
  fixtureB = await createFixture("two", "Private material belonging only to user B.");
}, 60_000);

afterEach(async () => {
  if (!database || !fixtureA || !fixtureB) {
    return;
  }

  await database
    .delete(schema.materialProcessingJobs)
    .where(inArray(schema.materialProcessingJobs.materialId, [fixtureA.materialId, fixtureB.materialId]));
});

afterAll(async () => {
  if (database) {
    const userIds = [fixtureA?.userId, fixtureB?.userId].filter(
      (userId): userId is string => Boolean(userId),
    );
    if (userIds.length > 0) {
      await database.delete(schema.workspaces).where(inArray(schema.workspaces.userId, userIds));
      await database.delete(schema.users).where(inArray(schema.users.id, userIds));
    }
  }
  await sqlClient?.end();
});

describe("material processing orchestration", () => {
  it("normalizes, fingerprints, chunks, validates and atomically saves a successful result", async () => {
    const { job, leaseToken } = await createRunningJob(fixtureA!.materialId);
    let observedInput: ProviderAnalysisInput | undefined;
    const recordingProvider = providerWith(async (input) => {
      observedInput = input;
      return mockProvider.analyze(input);
    });

    const result = await runMaterialProcessingJob(
      database,
      { jobId: job.id, leaseToken, providerKey: "mock", providerVersion: "1", modelId: null, provider: recordingProvider },
    );
    const [persistedJob] = await database
      .select()
      .from(schema.materialProcessingJobs)
      .where(eq(schema.materialProcessingJobs.id, job.id));
    const [persistedResult] = await database
      .select()
      .from(schema.materialAnalysisResults)
      .where(eq(schema.materialAnalysisResults.jobId, job.id));
    const [sourceMaterial] = await database
      .select({ text: schema.sourceMaterials.extractedText })
      .from(schema.sourceMaterials)
      .where(eq(schema.sourceMaterials.id, fixtureA!.materialId));

    expect(observedInput?.normalizedText).toBe(
      normalizeText(sourceMaterial.text!),
    );
    expect(observedInput?.chunks.length).toBeGreaterThan(1);
    expect(result.topic.text).toBe("Launch plan is confirmed.");
    expect(persistedJob.status).toBe("succeeded");
    expect(persistedJob.contentSha256).toBe(job.contentSha256);
    expect(persistedJob.pipelineVersion).toBe(PIPELINE_VERSION);
    expect(persistedJob.normalizerVersion).toBe(NORMALIZER_VERSION);
    expect(persistedJob.chunkerVersion).toBe(CHUNKER_VERSION);
    expect(persistedJob.providerKey).toBe("mock");
    expect(persistedJob.providerVersion).toBe(mockProvider.metadata.version);
    expect(persistedJob.leaseToken).toBeNull();
    expect(persistedResult.resultJson).toEqual(result);
  });

  it("persists provider version independently from pipeline version", async () => {
    const versionedProvider = providerWith(
      (input) => mockProvider.analyze(input),
      "2",
    );
    const job = await createMaterialProcessingJob(
      database,
      fixtureA!.materialId,
      { provider: versionedProvider },
    );

    expect(job.pipelineVersion).toBe("1.0");
    expect(job.providerVersion).toBe("2");
    expect(job.pipelineVersion).not.toBe(job.providerVersion);
    expect(job.normalizerVersion).toBe(NORMALIZER_VERSION);
    expect(job.chunkerVersion).toBe(CHUNKER_VERSION);
  });

  it("rejects empty normalized content before creating a job", async () => {
    const [emptyMaterial] = await database
      .insert(schema.sourceMaterials)
      .values({
        projectId: fixtureA!.projectId,
        title: "Empty normalized text",
        sourceType: "text",
        extractedText: " \r\n\t ",
        fileSizeBytes: 5,
        mimeType: "text/plain",
        status: "ready",
      })
      .returning({ id: schema.sourceMaterials.id });

    await expect(
      createMaterialProcessingJob(database, emptyMaterial.id, {
        providerKey: "mock",
        providerVersion: "1",
        modelId: null,
      }),
    ).rejects.toMatchObject({ code: "EMPTY_CONTENT" });
    expect(
      await database
        .select()
        .from(schema.materialProcessingJobs)
        .where(eq(schema.materialProcessingJobs.materialId, emptyMaterial.id)),
    ).toHaveLength(0);
  });

  it("rejects malformed provider output and stores only a safe failure message", async () => {
    const { job, leaseToken } = await createRunningJob(fixtureA!.materialId);
    const invalidProvider = providerWith(async () => (
      { topic: { text: "invalid" } } as unknown as ProviderAnalysisOutput
    ));

    await expect(
      runMaterialProcessingJob(
        database,
        { jobId: job.id, leaseToken, providerKey: "mock", providerVersion: "1", modelId: null, provider: invalidProvider },
      ),
    ).rejects.toMatchObject({
      code: "INVALID_PROVIDER_OUTPUT",
    });

    const [failedJob] = await database
      .select()
      .from(schema.materialProcessingJobs)
      .where(eq(schema.materialProcessingJobs.id, job.id));
    expect(failedJob.status).toBe("failed");
    expect(failedJob.errorCode).toBe("INVALID_PROVIDER_OUTPUT");
    expect(failedJob.errorMessage).not.toContain("Launch plan");
    expect(
      await database
        .select()
        .from(schema.materialAnalysisResults)
        .where(eq(schema.materialAnalysisResults.jobId, job.id)),
    ).toHaveLength(0);
  });

  it("converts provider errors to safe typed failures", async () => {
    const { job, leaseToken } = await createRunningJob(fixtureA!.materialId);
    const failingProvider = providerWith(async () => {
      throw new AIProviderError("unavailable", true);
    });

    await expect(
      runMaterialProcessingJob(
        database,
        { jobId: job.id, leaseToken, providerKey: "mock", providerVersion: "1", modelId: null, provider: failingProvider },
      ),
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
    });

    const [failedJob] = await database
      .select()
      .from(schema.materialProcessingJobs)
      .where(eq(schema.materialProcessingJobs.id, job.id));
    expect(failedJob.status).toBe("failed");
    expect(failedJob.errorMessage).toBe("The configured provider could not analyze the material.");
  });

  it("rolls back success when result insertion fails", async () => {
    const job = await createMaterialProcessingJob(database, fixtureA!.materialId, {
      providerKey: "mock",
      providerVersion: "1",
      modelId: null,
    });
    const [existingResult] = await database.transaction(async (transaction) => {
      await transaction
        .update(schema.materialProcessingJobs)
        .set({ status: "succeeded" })
        .where(eq(schema.materialProcessingJobs.id, job.id));
      return transaction
        .insert(schema.materialAnalysisResults)
        .values({
          jobId: job.id,
          schemaVersion: "1.0",
          resultJson: { seeded: true },
        })
        .returning();
    });
    const leaseToken = randomUUID();
    await database
      .update(schema.materialProcessingJobs)
      .set({ status: "running", leaseToken })
      .where(eq(schema.materialProcessingJobs.id, job.id));

    await expect(
      runMaterialProcessingJob(database, { jobId: job.id, leaseToken, providerKey: "mock", providerVersion: "1", modelId: null }),
    ).rejects.toMatchObject({
      code: "PERSISTENCE_ERROR",
    });

    const [failedJob] = await database
      .select()
      .from(schema.materialProcessingJobs)
      .where(eq(schema.materialProcessingJobs.id, job.id));
    const [resultAfterFailure] = await database
      .select()
      .from(schema.materialAnalysisResults)
      .where(eq(schema.materialAnalysisResults.jobId, job.id));
    expect(failedJob.status).toBe("failed");
    expect(resultAfterFailure.id).toBe(existingResult.id);
    expect(resultAfterFailure.resultJson).toEqual({ seeded: true });
  });

  it("rejects a stale lease before saving a result", async () => {
    const { job, leaseToken } = await createRunningJob(fixtureA!.materialId);
    const replacementLease = randomUUID();
    const replacingProvider = providerWith(async (input) => {
      await database
        .update(schema.materialProcessingJobs)
        .set({ leaseToken: replacementLease })
        .where(and(
          eq(schema.materialProcessingJobs.id, job.id),
          eq(schema.materialProcessingJobs.leaseToken, leaseToken),
        ));
      return mockProvider.analyze(input);
    });

    await expect(
      runMaterialProcessingJob(
        database,
        { jobId: job.id, leaseToken, providerKey: "mock", providerVersion: "1", modelId: null, provider: replacingProvider },
      ),
    ).rejects.toMatchObject({
      code: "STALE_LEASE",
    });

    const [stillRunning] = await database
      .select()
      .from(schema.materialProcessingJobs)
      .where(eq(schema.materialProcessingJobs.id, job.id));
    expect(stillRunning.status).toBe("running");
    expect(stillRunning.leaseToken).toBe(replacementLease);
    expect(
      await database
        .select()
        .from(schema.materialAnalysisResults)
        .where(eq(schema.materialAnalysisResults.jobId, job.id)),
    ).toHaveLength(0);
  });

  it("does not mix materials across workspace owners", async () => {
    const { job, leaseToken } = await createRunningJob(fixtureA!.materialId);
    await runMaterialProcessingJob(database, { jobId: job.id, leaseToken, providerKey: "mock", providerVersion: "1", modelId: null });

    const userBResults = await database
      .select({ jobId: schema.materialAnalysisResults.jobId })
      .from(schema.materialAnalysisResults)
      .innerJoin(
        schema.materialProcessingJobs,
        eq(schema.materialAnalysisResults.jobId, schema.materialProcessingJobs.id),
      )
      .innerJoin(
        schema.sourceMaterials,
        eq(schema.materialProcessingJobs.materialId, schema.sourceMaterials.id),
      )
      .innerJoin(schema.projects, eq(schema.sourceMaterials.projectId, schema.projects.id))
      .innerJoin(schema.workspaces, eq(schema.projects.workspaceId, schema.workspaces.id))
      .where(eq(schema.workspaces.userId, fixtureB!.userId));
    const [persistedResult] = await database
      .select()
      .from(schema.materialAnalysisResults)
      .where(eq(schema.materialAnalysisResults.jobId, job.id));

    expect(userBResults.map((row) => row.jobId)).not.toContain(job.id);
    expect(persistedResult.resultJson).toMatchObject({
      summary: expect.stringContaining("Launch plan"),
    });
    expect(JSON.stringify(persistedResult.resultJson)).not.toContain(
      "Private material belonging only to user B",
    );
  });
});

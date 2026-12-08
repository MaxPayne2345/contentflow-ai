import { randomUUID } from "node:crypto";
import postgres, { type Sql } from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { Database } from "@/db/client";

type Fixture = {
  userId: string;
  projectId: string;
  materialId: string;
};

const defaultJobValues = {
  contentSha256: "a".repeat(64),
  pipelineVersion: "1.0",
  normalizerVersion: "1.0",
  chunkerVersion: "1.0",
  providerKey: "mock",
  providerVersion: "1",
};

let sqlClient: Sql | undefined;
let database: Database;
let fixtureA: Fixture | undefined;
let fixtureB: Fixture | undefined;

function getSqlClient(): Sql {
  if (!sqlClient) {
    throw new Error("PostgreSQL client is unavailable.");
  }
  return sqlClient;
}

async function createFixture(label: string): Promise<Fixture> {
  const suffix = randomUUID();
  const [user] = await database
    .insert(schema.users)
    .values({
      id: `pipeline-${suffix}`,
      name: `Pipeline ${label}`,
      email: `pipeline-${suffix}@example.com`,
    })
    .returning({ id: schema.users.id });
  const [workspace] = await database
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.userId, user.id))
    .limit(1);
  const [project] = await database
    .insert(schema.projects)
    .values({ workspaceId: workspace.id, title: `Pipeline ${label}` })
    .returning({ id: schema.projects.id });
  const [material] = await database
    .insert(schema.sourceMaterials)
    .values({
      projectId: project.id,
      title: `Pipeline ${label}`,
      sourceType: "text",
      extractedText: "Pipeline schema integration test material.",
      fileSizeBytes: 42,
      mimeType: "text/plain",
    })
    .returning({ id: schema.sourceMaterials.id });

  return { userId: user.id, projectId: project.id, materialId: material.id };
}

async function insertJob(
  materialId: string,
  values: Partial<typeof schema.materialProcessingJobs.$inferInsert> = {},
) {
  const [job] = await database
    .insert(schema.materialProcessingJobs)
    .values({ materialId, ...defaultJobValues, ...values })
    .returning();
  return job;
}

async function createSuccessfulJobAndResult(materialId: string) {
  return database.transaction(async (transaction) => {
    const [job] = await transaction
      .insert(schema.materialProcessingJobs)
      .values({ materialId, ...defaultJobValues })
      .returning();

    await transaction
      .update(schema.materialProcessingJobs)
      .set({ status: "succeeded", finishedAt: new Date() })
      .where(eq(schema.materialProcessingJobs.id, job.id));

    const [result] = await transaction
      .insert(schema.materialAnalysisResults)
      .values({
        jobId: job.id,
        schemaVersion: "1.0",
        resultJson: { topic: "Integration test" },
      })
      .returning();

    return { job, result };
  });
}

beforeAll(async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for pipeline schema integration tests.");
  }

  sqlClient = postgres(databaseUrl, { max: 4, connect_timeout: 10 });
  database = drizzle({ client: sqlClient, schema });
  fixtureA = await createFixture("one");
  fixtureB = await createFixture("two");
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
    if (userIds.length === 0) {
      await sqlClient?.end();
      return;
    }
    await database.delete(schema.workspaces).where(inArray(schema.workspaces.userId, userIds));
    await database.delete(schema.users).where(inArray(schema.users.id, userIds));
  }
  await sqlClient?.end();
});

describe("AI pipeline schema PostgreSQL integration", () => {
  it("creates a queued job with defaults", async () => {
    const job = await insertJob(fixtureA!.materialId);

    expect(job).toMatchObject({
      materialId: fixtureA!.materialId,
      status: "queued",
      attempts: 0,
      maxAttempts: 3,
      retryOfJobId: null,
      leaseToken: null,
      providerVersion: "1",
    });
  });

  it("stores provider versions independently and has no database default", async () => {
    const [column] = await getSqlClient().unsafe(
      `SELECT format_type(a.atttypid, a.atttypmod) AS data_type,
              a.attnotnull AS not_null,
              pg_get_expr(d.adbin, d.adrelid) AS default_expression
       FROM pg_attribute a
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       WHERE a.attrelid = 'public.material_processing_jobs'::regclass
         AND a.attname = 'provider_version'
         AND NOT a.attisdropped`,
    );
    expect(column).toMatchObject({
      data_type: "text",
      not_null: true,
      default_expression: null,
    });

    const nullVersions = await getSqlClient().unsafe(
      `SELECT id
       FROM public.material_processing_jobs
       WHERE provider_version IS NULL`,
    );
    expect(nullVersions).toHaveLength(0);

    await expect(
      getSqlClient().unsafe(
        `INSERT INTO material_processing_jobs
          (material_id, status, content_sha256, pipeline_version, normalizer_version, chunker_version, provider_key)
         VALUES ($1, 'queued', $2, '1.0', '1.0', '1.0', 'mock')`,
        [fixtureA!.materialId, defaultJobValues.contentSha256],
      ),
    ).rejects.toThrow();

    const firstVersion = await insertJob(fixtureA!.materialId, {
      pipelineVersion: "1.0",
      providerVersion: "1",
    });
    await database
      .update(schema.materialProcessingJobs)
      .set({ status: "failed" })
      .where(eq(schema.materialProcessingJobs.id, firstVersion.id));
    const secondVersion = await insertJob(fixtureA!.materialId, {
      pipelineVersion: "1.0",
      providerVersion: "2",
    });

    expect(firstVersion.pipelineVersion).toBe(secondVersion.pipelineVersion);
    expect(firstVersion.providerVersion).toBe("1");
    expect(secondVersion.providerVersion).toBe("2");
  });

  it("requires a succeeded job for a result and allows only one result per job", async () => {
    const queuedJob = await insertJob(fixtureA!.materialId);
    await expect(
      database.insert(schema.materialAnalysisResults).values({
        jobId: queuedJob.id,
        schemaVersion: "1.0",
        resultJson: { topic: "Must not persist" },
      }),
    ).rejects.toMatchObject({
      cause: expect.objectContaining({
        constraint_name: "material_analysis_results_requires_succeeded_job",
      }),
    });
    await database
      .update(schema.materialProcessingJobs)
      .set({ status: "failed", finishedAt: new Date() })
      .where(eq(schema.materialProcessingJobs.id, queuedJob.id));

    const { job, result } = await createSuccessfulJobAndResult(fixtureA!.materialId);
    expect(result).toMatchObject({
      jobId: job.id,
      schemaVersion: "1.0",
      resultJson: { topic: "Integration test" },
    });

    await expect(
      database.insert(schema.materialAnalysisResults).values({
        jobId: job.id,
        schemaVersion: "1.0",
        resultJson: { topic: "Duplicate" },
      }),
    ).rejects.toThrow();
  });

  it("prevents concurrent active jobs and allows another job after completion", async () => {
    const attempts = await Promise.allSettled([
      insertJob(fixtureA!.materialId, { status: "queued" }),
      insertJob(fixtureA!.materialId, { status: "running" }),
    ]);
    const successfulAttempts = attempts.filter(
      (attempt): attempt is PromiseFulfilledResult<Awaited<ReturnType<typeof insertJob>>> =>
        attempt.status === "fulfilled",
    );
    expect(successfulAttempts).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === "rejected")).toHaveLength(1);

    const completedJob = successfulAttempts[0].value;
    await database
      .update(schema.materialProcessingJobs)
      .set({ status: "succeeded", finishedAt: new Date() })
      .where(eq(schema.materialProcessingJobs.id, completedJob.id));

    const nextJob = await insertJob(fixtureA!.materialId);
    expect(nextJob.status).toBe("queued");
  });

  it("enforces attempts, max attempts, hash and status constraints", async () => {
    const job = await insertJob(fixtureA!.materialId);

    await expect(
      database
        .update(schema.materialProcessingJobs)
        .set({ attempts: -1 })
        .where(eq(schema.materialProcessingJobs.id, job.id)),
    ).rejects.toThrow();
    await expect(
      database
        .update(schema.materialProcessingJobs)
        .set({ maxAttempts: 0 })
        .where(eq(schema.materialProcessingJobs.id, job.id)),
    ).rejects.toThrow();
    await expect(
      database
        .update(schema.materialProcessingJobs)
        .set({ attempts: 4, maxAttempts: 3 })
        .where(eq(schema.materialProcessingJobs.id, job.id)),
    ).rejects.toThrow();
    await expect(
      insertJob(fixtureA!.materialId, { contentSha256: "invalid" }),
    ).rejects.toThrow();
    await expect(
      getSqlClient().unsafe(
        `INSERT INTO material_processing_jobs
          (material_id, status, content_sha256, pipeline_version, normalizer_version, chunker_version, provider_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [fixtureA!.materialId, "unknown", defaultJobValues.contentSha256, "1.0", "1.0", "1.0", "mock"],
      ),
    ).rejects.toThrow();
  });

  it("cascades material and job deletions while nulling deleted retry parents", async () => {
    const { job: parentJob } = await createSuccessfulJobAndResult(fixtureA!.materialId);
    const retryJob = await insertJob(fixtureA!.materialId, {
      retryOfJobId: parentJob.id,
      status: "queued",
    });

    await database
      .delete(schema.materialProcessingJobs)
      .where(eq(schema.materialProcessingJobs.id, parentJob.id));

    const [remainingRetry] = await database
      .select()
      .from(schema.materialProcessingJobs)
      .where(eq(schema.materialProcessingJobs.id, retryJob.id));
    expect(remainingRetry.retryOfJobId).toBeNull();
    expect(
      await database
        .select()
        .from(schema.materialAnalysisResults)
        .where(eq(schema.materialAnalysisResults.jobId, parentJob.id)),
    ).toHaveLength(0);

    const [cascadeMaterial] = await database
      .insert(schema.sourceMaterials)
      .values({
        projectId: fixtureA!.projectId,
        title: "Cascade test material",
        sourceType: "text",
        extractedText: "Cascade test material content.",
        fileSizeBytes: 30,
        mimeType: "text/plain",
      })
      .returning({ id: schema.sourceMaterials.id });
    const { job, result } = await createSuccessfulJobAndResult(cascadeMaterial.id);
    await database
      .delete(schema.sourceMaterials)
      .where(eq(schema.sourceMaterials.id, cascadeMaterial.id));

    expect(
      await database
        .select()
        .from(schema.materialProcessingJobs)
        .where(eq(schema.materialProcessingJobs.materialId, cascadeMaterial.id)),
    ).toHaveLength(0);
    expect(
      await database
        .select()
        .from(schema.materialAnalysisResults)
        .where(eq(schema.materialAnalysisResults.jobId, job.id)),
    ).toHaveLength(0);
    expect(result.jobId).toBe(job.id);
  });

  it("keeps processing records associated with their owner's workspace chain", async () => {
    const job = await insertJob(fixtureA!.materialId);
    const userARecords = await database
      .select({ jobId: schema.materialProcessingJobs.id })
      .from(schema.materialProcessingJobs)
      .innerJoin(
        schema.sourceMaterials,
        eq(schema.materialProcessingJobs.materialId, schema.sourceMaterials.id),
      )
      .innerJoin(schema.projects, eq(schema.sourceMaterials.projectId, schema.projects.id))
      .innerJoin(schema.workspaces, eq(schema.projects.workspaceId, schema.workspaces.id))
      .where(eq(schema.workspaces.userId, fixtureA!.userId));
    const userBRecords = await database
      .select({ jobId: schema.materialProcessingJobs.id })
      .from(schema.materialProcessingJobs)
      .innerJoin(
        schema.sourceMaterials,
        eq(schema.materialProcessingJobs.materialId, schema.sourceMaterials.id),
      )
      .innerJoin(schema.projects, eq(schema.sourceMaterials.projectId, schema.projects.id))
      .innerJoin(schema.workspaces, eq(schema.projects.workspaceId, schema.workspaces.id))
      .where(eq(schema.workspaces.userId, fixtureB!.userId));

    expect(userARecords.map((record) => record.jobId)).toContain(job.id);
    expect(userBRecords.map((record) => record.jobId)).not.toContain(job.id);
  });

  it("installs the required indexes, foreign-key actions and result trigger", async () => {
    const indexes = await getSqlClient().unsafe(
      `SELECT indexdef
       FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename IN ('material_processing_jobs', 'material_analysis_results')`,
    );
    const indexDefinitions = indexes.map((row) => String(row.indexdef).toLowerCase());
    expect(indexDefinitions.some((definition) => definition.includes("material_id, created_at"))).toBe(true);
    expect(indexDefinitions.some((definition) => definition.includes("status, created_at"))).toBe(true);
    expect(indexDefinitions.some((definition) => definition.includes("locked_until"))).toBe(true);
    expect(
      indexDefinitions.some(
        (definition) =>
          definition.includes("unique") &&
          definition.includes("material_id") &&
          definition.includes("queued") &&
          definition.includes("running"),
      ),
    ).toBe(true);
    expect(
      indexDefinitions.some(
        (definition) => definition.includes("unique") && definition.includes("job_id"),
      ),
    ).toBe(true);

    const foreignKeys = await getSqlClient().unsafe(
      `SELECT c.conrelid::regclass::text AS table_name,
              c.confrelid::regclass::text AS referenced_table,
              c.confdeltype::text AS delete_action
       FROM pg_constraint c
       WHERE c.contype = 'f'
         AND c.conrelid IN (
           'public.material_processing_jobs'::regclass,
           'public.material_analysis_results'::regclass
         )`,
    );
    expect(foreignKeys).toHaveLength(3);
    expect(
      foreignKeys.some(
        (key) =>
          key.table_name === "material_processing_jobs" &&
          key.referenced_table === "source_materials" &&
          key.delete_action === "c",
      ),
    ).toBe(true);
    expect(
      foreignKeys.some(
        (key) =>
          key.table_name === "material_processing_jobs" &&
          key.referenced_table === "material_processing_jobs" &&
          key.delete_action === "n",
      ),
    ).toBe(true);
    expect(
      foreignKeys.some(
        (key) =>
          key.table_name === "material_analysis_results" &&
          key.referenced_table === "material_processing_jobs" &&
          key.delete_action === "c",
      ),
    ).toBe(true);

    const triggers = await getSqlClient().unsafe(
      `SELECT tgname
       FROM pg_trigger
       WHERE tgrelid = 'public.material_analysis_results'::regclass
         AND NOT tgisinternal`,
    );
    expect(triggers.map((trigger) => trigger.tgname)).toContain(
      "material_analysis_results_requires_succeeded_job",
    );
  });
});

import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { materialProcessingJobs } from "@/db/schema";
import { MaterialProcessingError } from "@/lib/material-processing-errors";

const RECOVERY_BATCH_SIZE = 100;

export type ClaimedProcessingJob = {
  id: string;
  materialId: string;
  leaseToken: string;
  attempts: number;
  maxAttempts: number;
  createdAt: Date;
  providerKey: string;
  providerVersion: string;
  modelId: string | null;
};

export type RecoveredProcessingJob = {
  id: string;
  status: "queued" | "failed";
  attempts: number;
  maxAttempts: number;
};

export async function claimNextProcessingJob(
  database: Database,
  leaseDurationMs: number,
  materialIds?: readonly string[],
): Promise<ClaimedProcessingJob | undefined> {
  if (materialIds?.length === 0) {
    return undefined;
  }
  return database.transaction(async (transaction) => {
    const [candidate] = await transaction
      .select({
        id: materialProcessingJobs.id,
        materialId: materialProcessingJobs.materialId,
        attempts: materialProcessingJobs.attempts,
        maxAttempts: materialProcessingJobs.maxAttempts,
        createdAt: materialProcessingJobs.createdAt,
        providerKey: materialProcessingJobs.providerKey,
        providerVersion: materialProcessingJobs.providerVersion,
        modelId: materialProcessingJobs.modelId,
      })
      .from(materialProcessingJobs)
      .where(and(
        eq(materialProcessingJobs.status, "queued"),
        sql`(${materialProcessingJobs.lockedUntil} is null
          or ${materialProcessingJobs.lockedUntil} <= now())`,
        sql`${materialProcessingJobs.attempts} < ${materialProcessingJobs.maxAttempts}`,
        ...(materialIds ? [inArray(materialProcessingJobs.materialId, [...materialIds])] : []),
      ))
      .orderBy(asc(materialProcessingJobs.createdAt), asc(materialProcessingJobs.id))
      .limit(1)
      .for("update", { skipLocked: true });

    if (!candidate) {
      return undefined;
    }

    const leaseToken = randomUUID();
    const [claimed] = await transaction
      .update(materialProcessingJobs)
      .set({
        status: "running",
        attempts: sql`${materialProcessingJobs.attempts} + 1`,
        startedAt: sql`now()`,
        finishedAt: null,
        lockedUntil: sql`now() + (${leaseDurationMs} * interval '1 millisecond')`,
        heartbeatAt: sql`now()`,
        leaseToken,
      })
      .where(and(
        eq(materialProcessingJobs.id, candidate.id),
        eq(materialProcessingJobs.status, "queued"),
        sql`${materialProcessingJobs.attempts} < ${materialProcessingJobs.maxAttempts}`,
        sql`(${materialProcessingJobs.lockedUntil} is null
          or ${materialProcessingJobs.lockedUntil} <= now())`,
      ))
      .returning({
        id: materialProcessingJobs.id,
        materialId: materialProcessingJobs.materialId,
        attempts: materialProcessingJobs.attempts,
        maxAttempts: materialProcessingJobs.maxAttempts,
        createdAt: materialProcessingJobs.createdAt,
        leaseToken: materialProcessingJobs.leaseToken,
        providerKey: materialProcessingJobs.providerKey,
        providerVersion: materialProcessingJobs.providerVersion,
        modelId: materialProcessingJobs.modelId,
      });

    if (!claimed?.leaseToken) {
      return undefined;
    }

    return {
      id: claimed.id,
      materialId: claimed.materialId,
      leaseToken: claimed.leaseToken,
      attempts: claimed.attempts,
      maxAttempts: claimed.maxAttempts,
      createdAt: claimed.createdAt,
      providerKey: claimed.providerKey,
      providerVersion: claimed.providerVersion,
      modelId: claimed.modelId,
    };
  });
}

export async function recoverExpiredProcessingJobs(
  database: Database,
  materialIds?: readonly string[],
): Promise<RecoveredProcessingJob[]> {
  if (materialIds?.length === 0) {
    return [];
  }
  return database.transaction(async (transaction) => {
    const recovered: RecoveredProcessingJob[] = [];
    const expired = await transaction
      .select({
        id: materialProcessingJobs.id,
        attempts: materialProcessingJobs.attempts,
        maxAttempts: materialProcessingJobs.maxAttempts,
      })
      .from(materialProcessingJobs)
      .where(and(
        eq(materialProcessingJobs.status, "running"),
        sql`${materialProcessingJobs.lockedUntil} < now()`,
        ...(materialIds ? [inArray(materialProcessingJobs.materialId, [...materialIds])] : []),
      ))
      .orderBy(asc(materialProcessingJobs.lockedUntil), asc(materialProcessingJobs.createdAt))
      .limit(RECOVERY_BATCH_SIZE)
      .for("update", { skipLocked: true });

    for (const job of expired) {
      const exhausted = job.attempts >= job.maxAttempts;
      const status = exhausted ? "failed" : "queued";
      const [updated] = await transaction
        .update(materialProcessingJobs)
        .set({
          status,
          errorCode: exhausted ? "ATTEMPTS_EXHAUSTED" : null,
          errorMessage: exhausted ? new MaterialProcessingError("ATTEMPTS_EXHAUSTED").message : null,
          startedAt: exhausted ? materialProcessingJobs.startedAt : null,
          finishedAt: exhausted ? sql`now()` : null,
          lockedUntil: null,
          heartbeatAt: null,
          leaseToken: null,
        })
        .where(and(
          eq(materialProcessingJobs.id, job.id),
          eq(materialProcessingJobs.status, "running"),
          sql`${materialProcessingJobs.lockedUntil} < now()`,
        ))
        .returning({ id: materialProcessingJobs.id });

      if (updated) {
        recovered.push({
          id: job.id,
          status,
          attempts: job.attempts,
          maxAttempts: job.maxAttempts,
        });
      }
    }

    const exhaustedQueued = await transaction
      .select({
        id: materialProcessingJobs.id,
        attempts: materialProcessingJobs.attempts,
        maxAttempts: materialProcessingJobs.maxAttempts,
      })
      .from(materialProcessingJobs)
      .where(and(
        eq(materialProcessingJobs.status, "queued"),
        sql`${materialProcessingJobs.attempts} >= ${materialProcessingJobs.maxAttempts}`,
        ...(materialIds ? [inArray(materialProcessingJobs.materialId, [...materialIds])] : []),
      ))
      .orderBy(asc(materialProcessingJobs.createdAt), asc(materialProcessingJobs.id))
      .limit(RECOVERY_BATCH_SIZE)
      .for("update", { skipLocked: true });

    for (const job of exhaustedQueued) {
      const [updated] = await transaction
        .update(materialProcessingJobs)
        .set({
          status: "failed",
          errorCode: "ATTEMPTS_EXHAUSTED",
          errorMessage: new MaterialProcessingError("ATTEMPTS_EXHAUSTED").message,
          finishedAt: sql`now()`,
          lockedUntil: null,
          heartbeatAt: null,
          leaseToken: null,
        })
        .where(and(
          eq(materialProcessingJobs.id, job.id),
          eq(materialProcessingJobs.status, "queued"),
          sql`${materialProcessingJobs.attempts} >= ${materialProcessingJobs.maxAttempts}`,
        ))
        .returning({ id: materialProcessingJobs.id });

      if (updated) {
        recovered.push({
          id: job.id,
          status: "failed",
          attempts: job.attempts,
          maxAttempts: job.maxAttempts,
        });
      }
    }

    return recovered;
  });
}

export async function renewProcessingJobLease(
  database: Database,
  job: Pick<ClaimedProcessingJob, "id" | "leaseToken">,
  leaseDurationMs: number,
): Promise<boolean> {
  const renewed = await database
    .update(materialProcessingJobs)
    .set({
      lockedUntil: sql`now() + (${leaseDurationMs} * interval '1 millisecond')`,
      heartbeatAt: sql`now()`,
    })
    .where(and(
      eq(materialProcessingJobs.id, job.id),
      eq(materialProcessingJobs.status, "running"),
      eq(materialProcessingJobs.leaseToken, job.leaseToken),
      sql`${materialProcessingJobs.lockedUntil} > now()`,
    ))
    .returning({ id: materialProcessingJobs.id });

  return renewed.length === 1;
}

export async function expireProcessingJobLease(
  database: Database,
  job: Pick<ClaimedProcessingJob, "id" | "leaseToken">,
): Promise<boolean> {
  const expired = await database
    .update(materialProcessingJobs)
    .set({
      lockedUntil: sql`now() - interval '1 millisecond'`,
      heartbeatAt: null,
      leaseToken: null,
    })
    .where(and(
      eq(materialProcessingJobs.id, job.id),
      eq(materialProcessingJobs.status, "running"),
      eq(materialProcessingJobs.leaseToken, job.leaseToken),
    ))
    .returning({ id: materialProcessingJobs.id });

  return expired.length === 1;
}

export async function settleProcessingJobFailure(
  database: Database,
  job: ClaimedProcessingJob,
  error: MaterialProcessingError,
  retryDelayMs: number,
  retryable: boolean,
): Promise<"retry_scheduled" | "failed" | "lease_lost"> {
  const willRetry = retryable && job.attempts < job.maxAttempts;
  const failure = retryable && !willRetry
    ? new MaterialProcessingError("ATTEMPTS_EXHAUSTED")
    : error;
  const updated = await database
    .update(materialProcessingJobs)
    .set({
      status: willRetry ? "queued" : "failed",
      errorCode: willRetry ? null : failure.code,
      errorMessage: willRetry ? null : failure.message,
      startedAt: willRetry ? null : materialProcessingJobs.startedAt,
      finishedAt: willRetry ? null : sql`now()`,
      lockedUntil: willRetry
        ? sql`now() + (${retryDelayMs} * interval '1 millisecond')`
        : null,
      heartbeatAt: null,
      leaseToken: null,
    })
    .where(and(
      eq(materialProcessingJobs.id, job.id),
      eq(materialProcessingJobs.status, "running"),
      eq(materialProcessingJobs.leaseToken, job.leaseToken),
      eq(materialProcessingJobs.attempts, job.attempts),
      sql`${materialProcessingJobs.lockedUntil} > now()`,
    ))
    .returning({ id: materialProcessingJobs.id });

  if (updated.length !== 1) {
    return "lease_lost";
  }
  return willRetry ? "retry_scheduled" : "failed";
}

export function retryDelayForAttempt(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
): number {
  return Math.min(baseDelayMs * 2 ** Math.max(0, attempt - 1), maxDelayMs);
}

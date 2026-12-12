import type { Database } from "@/db/client";
import {
  MaterialProcessingError,
} from "@/lib/material-processing-errors";
import { runMaterialProcessingJob } from "@/lib/material-processing";
import type { AIProvider } from "@/lib/ai-provider";
import type { WorkerConfig } from "@/worker/worker-config";
import { maintainProcessingJobLease } from "@/worker/worker-heartbeat";
import {
  claimNextProcessingJob,
  expireProcessingJobLease,
  recoverExpiredProcessingJobs,
  retryDelayForAttempt,
  settleProcessingJobFailure,
  type ClaimedProcessingJob,
} from "@/worker/worker-queue";
import { consoleWorkerLogger, type WorkerLogger } from "@/worker/worker-logger";
import { waitForWorkerDelay } from "@/worker/worker-timers";
import { resolveProviderByMetadata, type JobProviderMetadata } from "@/lib/provider-factory";

type WorkerDependencies = {
  logger?: WorkerLogger;
  materialIds?: readonly string[];
};

type ActiveExecution = {
  job: ClaimedProcessingJob;
  promise: Promise<void>;
  cancelForShutdown: () => Promise<boolean>;
};

function startClaimedJob(
  database: Database,
  job: ClaimedProcessingJob,
  config: WorkerConfig,
  logger: WorkerLogger,
): ActiveExecution {
  // Resolve provider via Factory from the claimed job's metadata.
  const factoryMetadata: JobProviderMetadata = {
    providerKey: job.providerKey,
    providerVersion: job.providerVersion,
    modelId: job.modelId,
  };
  const provider = resolveProviderByMetadata(factoryMetadata);
  const processingController = new AbortController();
  const heartbeatController = new AbortController();
  let cancellationReason: "shutdown" | "lease_lost" | undefined;
  let processingSucceeded = false;

  const heartbeat = maintainProcessingJobLease(
    database,
    job,
    config,
    heartbeatController.signal,
    logger,
    (reason) => {
      if (cancellationReason || processingSucceeded) {
        return;
      }
      cancellationReason = "lease_lost";
      logger("Lease lost", {
        job_id: job.id,
        status: "running",
        attempt: job.attempts,
        error_code: reason,
      });
      processingController.abort();
    },
  );

  const promise = (async () => {
    const startedAt = Date.now();
    try {
      await runMaterialProcessingJob(database, {
        jobId: job.id,
        leaseToken: job.leaseToken,
        providerKey: job.providerKey,
        providerVersion: job.providerVersion,
        modelId: job.modelId,
        provider,
        providerOptions: { signal: processingController.signal },
        deferFailurePersistence: true,
      });
      processingSucceeded = true;
      logger("Job succeeded", {
        job_id: job.id,
        status: "succeeded",
        attempt: job.attempts,
        duration_ms: Date.now() - startedAt,
      });
    } catch (error) {
      if (cancellationReason || processingController.signal.aborted) {
        if (cancellationReason === "lease_lost") {
          return;
        }
        return;
      }
      if (error instanceof MaterialProcessingError && error.code === "STALE_LEASE") {
        logger("Lease lost", {
          job_id: job.id,
          status: "running",
          attempt: job.attempts,
          error_code: error.code,
        });
        return;
      }

      const processingError = error instanceof MaterialProcessingError
        ? error
        : new MaterialProcessingError("WORKER_FAILURE");
      const retryable = processingError.retryable ||
        processingError.code === "PERSISTENCE_ERROR";
      const retryDelayMs = retryDelayForAttempt(
        job.attempts,
        config.retryBaseDelayMs,
        config.retryMaxDelayMs,
      );

      try {
        const outcome = await settleProcessingJobFailure(
          database,
          job,
          processingError,
          retryDelayMs,
          retryable,
        );
        if (outcome === "lease_lost") {
          logger("Lease lost", {
            job_id: job.id,
            status: "running",
            attempt: job.attempts,
            error_code: "STALE_LEASE",
          });
        } else if (outcome === "retry_scheduled") {
          logger("Job failed", {
            job_id: job.id,
            status: "queued",
            attempt: job.attempts,
            duration_ms: Date.now() - startedAt,
            error_code: processingError.code,
          });
          logger("Job retry scheduled", {
            job_id: job.id,
            status: "queued",
            attempt: job.attempts,
            error_code: processingError.code,
            retry_delay_ms: retryDelayMs,
          });
        } else {
          logger("Job failed", {
            job_id: job.id,
            status: "failed",
            attempt: job.attempts,
            duration_ms: Date.now() - startedAt,
            error_code: retryable && job.attempts >= job.maxAttempts
              ? "ATTEMPTS_EXHAUSTED"
              : processingError.code,
          });
        }
      } catch {
        logger("Job failure persistence deferred to lease recovery", {
          job_id: job.id,
          status: "running",
          attempt: job.attempts,
          error_code: "PERSISTENCE_ERROR",
        });
      }
    } finally {
      heartbeatController.abort();
      await heartbeat;
    }
  })();

  return {
    job,
    promise,
    cancelForShutdown: async () => {
      cancellationReason = "shutdown";
      processingController.abort();
      try {
        return await expireProcessingJobLease(database, job);
      } finally {
        heartbeatController.abort();
        await heartbeat;
      }
    },
  };
}

export async function runWorker(
  database: Database,
  config: WorkerConfig,
  signal: AbortSignal,
  dependencies: WorkerDependencies = {},
): Promise<void> {
  const logger = dependencies.logger ?? consoleWorkerLogger;
  const active = new Map<string, ActiveExecution>();

  logger("Worker started", {
    concurrency: config.concurrency,
    poll_interval_ms: config.pollIntervalMs,
    lease_duration_ms: config.leaseDurationMs,
    heartbeat_interval_ms: config.heartbeatIntervalMs,
  });

  while (!signal.aborted) {
    try {
      const recovered = await recoverExpiredProcessingJobs(database, dependencies.materialIds);
      for (const job of recovered) {
        logger(job.status === "queued" ? "Job recovered" : "Job failed", {
          job_id: job.id,
          status: job.status,
          attempt: job.attempts,
          error_code: job.status === "failed" ? "ATTEMPTS_EXHAUSTED" : null,
        });
      }

      while (!signal.aborted && active.size < config.concurrency) {
        const job = await claimNextProcessingJob(
          database,
          config.leaseDurationMs,
          dependencies.materialIds,
        );
        if (!job) {
          break;
        }

        logger("Job claimed", {
          job_id: job.id,
          status: "running",
          attempt: job.attempts,
        });
        const execution = startClaimedJob(database, job, config, logger);
        active.set(job.id, execution);
        void execution.promise.then(() => {
          active.delete(job.id);
        });
      }
    } catch {
      logger("Worker queue operation failed", { error_code: "PERSISTENCE_ERROR" });
    }

    if (signal.aborted) {
      break;
    }

    const waitController = new AbortController();
    const pollSignal = AbortSignal.any([signal, waitController.signal]);
    const poll = waitForWorkerDelay(config.pollIntervalMs, pollSignal);
    try {
      if (active.size === 0) {
        await poll;
      } else {
        await Promise.race([
          poll,
          ...[...active.values()].map((execution) => execution.promise),
        ]);
      }
    } finally {
      waitController.abort();
    }
  }

  if (active.size > 0) {
    const drain = Promise.all([...active.values()].map((execution) => execution.promise));
    const timeoutController = new AbortController();
    const timeout = waitForWorkerDelay(config.shutdownTimeoutMs, timeoutController.signal);
    const drained = await Promise.race([
      drain.then(() => true),
      timeout.then(() => false),
    ]);
    timeoutController.abort();

    if (!drained) {
      const executions = [...active.values()];
      logger("Shutdown timeout reached", { active_jobs: executions.length });
      await Promise.all(executions.map(async (execution) => {
        try {
          const expired = await execution.cancelForShutdown();
          logger("Job lease released for recovery", {
            job_id: execution.job.id,
            status: "running",
            attempt: execution.job.attempts,
            lease_expired: expired,
          });
        } catch {
          logger("Job lease will expire naturally", {
            job_id: execution.job.id,
            status: "running",
            attempt: execution.job.attempts,
            error_code: "PERSISTENCE_ERROR",
          });
        }
      }));
    }
  }

  logger("Worker stopped", { active_jobs: active.size });
}

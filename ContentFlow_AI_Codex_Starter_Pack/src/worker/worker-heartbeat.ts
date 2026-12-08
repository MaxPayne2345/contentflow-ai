import type { Database } from "@/db/client";
import type { WorkerConfig } from "@/worker/worker-config";
import type { WorkerLogger } from "@/worker/worker-logger";
import { waitForWorkerDelay } from "@/worker/worker-timers";
import {
  renewProcessingJobLease,
  type ClaimedProcessingJob,
} from "@/worker/worker-queue";

export async function maintainProcessingJobLease(
  database: Database,
  job: ClaimedProcessingJob,
  config: WorkerConfig,
  signal: AbortSignal,
  logger: WorkerLogger,
  onLeaseLost: (reason: "LEASE_LOST" | "PERSISTENCE_ERROR") => void,
): Promise<void> {
  while (!signal.aborted) {
    await waitForWorkerDelay(config.heartbeatIntervalMs, signal);
    if (signal.aborted) {
      return;
    }

    let renewed: boolean;
    try {
      renewed = await renewProcessingJobLease(database, job, config.leaseDurationMs);
    } catch {
      onLeaseLost("PERSISTENCE_ERROR");
      return;
    }

    if (!renewed) {
      onLeaseLost("LEASE_LOST");
      return;
    }

    logger("Lease renewed", {
      job_id: job.id,
      status: "running",
      attempt: job.attempts,
    });
  }
}

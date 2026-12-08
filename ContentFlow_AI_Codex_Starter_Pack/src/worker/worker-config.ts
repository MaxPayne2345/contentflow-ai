export type WorkerConfig = {
  pollIntervalMs: number;
  concurrency: number;
  leaseDurationMs: number;
  heartbeatIntervalMs: number;
  shutdownTimeoutMs: number;
  retryBaseDelayMs: number;
  retryMaxDelayMs: number;
};

function readInteger(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const raw = env[name];
  if (raw === undefined) {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a positive integer.`);
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be between ${minimum} and ${maximum}.`);
  }
  return value;
}

export function loadWorkerConfig(
  env: Record<string, string | undefined> = process.env,
): WorkerConfig {
  const config: WorkerConfig = {
    pollIntervalMs: readInteger(env, "WORKER_POLL_INTERVAL_MS", 2_000, 10, 60_000),
    concurrency: readInteger(env, "WORKER_CONCURRENCY", 1, 1, 32),
    leaseDurationMs: readInteger(env, "WORKER_LEASE_DURATION_MS", 60_000, 1_000, 600_000),
    heartbeatIntervalMs: readInteger(env, "WORKER_HEARTBEAT_INTERVAL_MS", 15_000, 100, 300_000),
    shutdownTimeoutMs: readInteger(env, "WORKER_SHUTDOWN_TIMEOUT_MS", 30_000, 0, 600_000),
    retryBaseDelayMs: readInteger(env, "WORKER_RETRY_BASE_DELAY_MS", 1_000, 10, 300_000),
    retryMaxDelayMs: readInteger(env, "WORKER_RETRY_MAX_DELAY_MS", 30_000, 10, 3_600_000),
  };

  if (config.heartbeatIntervalMs >= config.leaseDurationMs) {
    throw new Error("WORKER_HEARTBEAT_INTERVAL_MS must be less than WORKER_LEASE_DURATION_MS.");
  }
  if (config.retryMaxDelayMs < config.retryBaseDelayMs) {
    throw new Error("WORKER_RETRY_MAX_DELAY_MS must not be less than WORKER_RETRY_BASE_DELAY_MS.");
  }

  return config;
}

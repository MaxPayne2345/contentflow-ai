import { describe, expect, it } from "vitest";
import { loadWorkerConfig } from "@/worker/worker-config";

describe("worker configuration", () => {
  it("uses documented defaults", () => {
    expect(loadWorkerConfig({})).toEqual({
      pollIntervalMs: 2_000,
      concurrency: 1,
      leaseDurationMs: 60_000,
      heartbeatIntervalMs: 15_000,
      shutdownTimeoutMs: 30_000,
      retryBaseDelayMs: 1_000,
      retryMaxDelayMs: 30_000,
    });
  });

  it("rejects unsafe lease and retry intervals", () => {
    expect(() => loadWorkerConfig({
      WORKER_HEARTBEAT_INTERVAL_MS: "60000",
    })).toThrow("WORKER_HEARTBEAT_INTERVAL_MS");
    expect(() => loadWorkerConfig({
      WORKER_RETRY_BASE_DELAY_MS: "2000",
      WORKER_RETRY_MAX_DELAY_MS: "1000",
    })).toThrow("WORKER_RETRY_MAX_DELAY_MS");
    expect(() => loadWorkerConfig({
      WORKER_CONCURRENCY: "0",
    })).toThrow("WORKER_CONCURRENCY");
  });
});

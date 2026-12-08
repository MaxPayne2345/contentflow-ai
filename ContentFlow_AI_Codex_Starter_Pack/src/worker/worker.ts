import { config as loadDotEnv } from "dotenv";
import { runWorker } from "@/worker/worker-runner";
import { loadWorkerConfig } from "@/worker/worker-config";
import { consoleWorkerLogger } from "@/worker/worker-logger";
import { createWorkerDatabase } from "@/worker/worker-database";

loadDotEnv({ path: ".env.local" });
loadDotEnv();

async function main(): Promise<void> {
  let sqlClient: ReturnType<typeof createWorkerDatabase>["sqlClient"] | undefined;
  try {
    const config = loadWorkerConfig();
    const workerDatabase = createWorkerDatabase(config);
    sqlClient = workerDatabase.sqlClient;
    await sqlClient`select 1`;

    const shutdown = new AbortController();
    const handleSigint = () => {
      if (!shutdown.signal.aborted) {
        consoleWorkerLogger("Shutdown started", { signal: "SIGINT" });
        shutdown.abort();
      }
    };
    const handleSigterm = () => {
      if (!shutdown.signal.aborted) {
        consoleWorkerLogger("Shutdown started", { signal: "SIGTERM" });
        shutdown.abort();
      }
    };

    process.once("SIGINT", handleSigint);
    process.once("SIGTERM", handleSigterm);
    try {
      await runWorker(workerDatabase.database, config, shutdown.signal);
    } finally {
      process.off("SIGINT", handleSigint);
      process.off("SIGTERM", handleSigterm);
    }
  } catch {
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      event: "Worker startup or runtime failed",
      error_code: "WORKER_FAILURE",
    }));
    process.exitCode = 1;
  } finally {
    if (sqlClient) {
      try {
        await sqlClient.end({ timeout: 5 });
      } catch {
        console.error(JSON.stringify({
          timestamp: new Date().toISOString(),
          event: "Worker database shutdown failed",
          error_code: "PERSISTENCE_ERROR",
        }));
        process.exitCode = 1;
      }
    }
  }
}

void main();

import postgres, { type Sql } from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { Database } from "@/db/client";
import type { WorkerConfig } from "@/worker/worker-config";

export function createWorkerDatabase(config: WorkerConfig): {
  database: Database;
  sqlClient: Sql;
} {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required.");
  }

  const sqlClient = postgres(connectionString, {
    max: Math.min(64, config.concurrency * 2 + 4),
    idle_timeout: 20,
    connect_timeout: 10,
  });

  return {
    database: drizzle({ client: sqlClient, schema }),
    sqlClient,
  };
}

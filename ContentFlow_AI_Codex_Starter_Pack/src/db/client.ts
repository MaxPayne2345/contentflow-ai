import "server-only";

import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import * as schema from "@/db/schema";

export type Database = PostgresJsDatabase<typeof schema>;

const globalForDatabase = globalThis as typeof globalThis & {
  contentFlowSql?: Sql;
  contentFlowDatabase?: Database;
};

export function getDatabase(): Database {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("Database is not configured. Set DATABASE_URL.");
  }

  if (!globalForDatabase.contentFlowSql) {
    globalForDatabase.contentFlowSql = postgres(connectionString, {
      max: 5,
      idle_timeout: 20,
      connect_timeout: 10,
    });
  }

  globalForDatabase.contentFlowDatabase ??= drizzle({
    client: globalForDatabase.contentFlowSql,
    schema,
  });

  return globalForDatabase.contentFlowDatabase;
}
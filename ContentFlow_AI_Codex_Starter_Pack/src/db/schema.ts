import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  timestamp,
  text,
  type AnyPgColumn,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { users } from "@/db/auth-schema";

export {
  accounts,
  auth_rate_limits,
  sessions,
  sessionsRelations,
  users,
  usersRelations,
  verifications,
} from "@/db/auth-schema";

export const projectStatus = pgEnum("project_status", ["active", "archived"]);
export const sourceMaterialType = pgEnum("source_material_type", ["text", "txt", "docx", "pdf"]);
export const sourceMaterialStatus = pgEnum("source_material_status", [
  "uploaded",
  "processing",
  "ready",
  "failed",
]);
export const materialProcessingStatus = pgEnum("material_processing_status", [
  "queued",
  "running",
  "succeeded",
  "failed",
]);

export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 120 }).notNull(),
    description: text("description"),
    status: projectStatus("status").default("active").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_projects_workspace_created").on(table.workspaceId, table.createdAt),
    check("projects_title_length", sql`char_length(btrim(${table.title})) between 1 and 120`),
  ],
);

export const sourceMaterials = pgTable(
  "source_materials",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 200 }).notNull(),
    sourceType: sourceMaterialType("source_type").notNull(),
    originalFilename: varchar("original_filename", { length: 255 }),
    storageKey: varchar("storage_key", { length: 36 }),
    extractedText: text("extracted_text"),
    fileSizeBytes: integer("file_size_bytes").notNull(),
    mimeType: varchar("mime_type", { length: 127 }).notNull(),
    status: sourceMaterialStatus("status").default("uploaded").notNull(),
    errorMessage: varchar("error_message", { length: 500 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_source_materials_project_created").on(table.projectId, table.createdAt),
    uniqueIndex("source_materials_storage_key_unique")
      .on(table.storageKey)
      .where(sql`${table.storageKey} is not null`),
    check(
      "source_materials_file_size_bytes_range",
      sql`${table.fileSizeBytes} between 0 and 20971520`,
    ),
    check(
      "source_materials_title_length",
      sql`char_length(btrim(${table.title})) between 1 and 200`,
    ),
  ],
);

export const materialProcessingJobs = pgTable(
  "material_processing_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    materialId: uuid("material_id")
      .notNull()
      .references(() => sourceMaterials.id, { onDelete: "cascade" }),
    status: materialProcessingStatus("status").default("queued").notNull(),
    contentSha256: varchar("content_sha256", { length: 64 }).notNull(),
    pipelineVersion: varchar("pipeline_version", { length: 32 }).notNull(),
    normalizerVersion: varchar("normalizer_version", { length: 32 }).notNull(),
    chunkerVersion: varchar("chunker_version", { length: 32 }).notNull(),
    providerKey: varchar("provider_key", { length: 64 }).notNull(),
    providerVersion: text("provider_version").notNull(),
    modelId: varchar("model_id", { length: 128 }),
    attempts: integer("attempts").default(0).notNull(),
    maxAttempts: integer("max_attempts").default(3).notNull(),
    retryOfJobId: uuid("retry_of_job_id").references(
      (): AnyPgColumn => materialProcessingJobs.id,
      { onDelete: "set null" },
    ),
    errorCode: varchar("error_code", { length: 64 }),
    errorMessage: varchar("error_message", { length: 500 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    leaseToken: uuid("lease_token"),
  },
  (table) => [
    index("idx_material_processing_jobs_material_created").on(table.materialId, table.createdAt),
    index("idx_material_processing_jobs_queue_status_created").on(table.status, table.createdAt),
    index("idx_material_processing_jobs_expired_lease")
      .on(table.lockedUntil)
      .where(sql`${table.status} = 'running' and ${table.lockedUntil} is not null`),
    uniqueIndex("material_processing_jobs_active_per_material_unique")
      .on(table.materialId)
      .where(sql`${table.status} in ('queued', 'running')`),
    check("material_processing_jobs_attempts_nonnegative", sql`${table.attempts} >= 0`),
    check("material_processing_jobs_max_attempts_range", sql`${table.maxAttempts} between 1 and 10`),
    check(
      "material_processing_jobs_attempts_within_limit",
      sql`${table.attempts} <= ${table.maxAttempts}`,
    ),
    check(
      "material_processing_jobs_content_sha256_format",
      sql`${table.contentSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "material_processing_jobs_versions_not_empty",
      sql`char_length(btrim(${table.pipelineVersion})) > 0
        and char_length(btrim(${table.normalizerVersion})) > 0
        and char_length(btrim(${table.chunkerVersion})) > 0`,
    ),
    check("material_processing_jobs_provider_key_not_empty", sql`char_length(btrim(${table.providerKey})) > 0`),
  ],
);

export const materialAnalysisResults = pgTable(
  "material_analysis_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => materialProcessingJobs.id, { onDelete: "cascade" }),
    schemaVersion: varchar("schema_version", { length: 32 }).notNull(),
    resultJson: jsonb("result_json").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("material_analysis_results_job_id_unique").on(table.jobId),
    check("material_analysis_results_schema_version_not_empty", sql`char_length(btrim(${table.schemaVersion})) > 0`),
    check("material_analysis_results_json_object", sql`jsonb_typeof(${table.resultJson}) = 'object'`),
  ],
);

export type Project = typeof projects.$inferSelect;
export type NewProject = typeof projects.$inferInsert;
export type SourceMaterial = typeof sourceMaterials.$inferSelect;
export type NewSourceMaterial = typeof sourceMaterials.$inferInsert;
export type MaterialProcessingJob = typeof materialProcessingJobs.$inferSelect;
export type NewMaterialProcessingJob = typeof materialProcessingJobs.$inferInsert;
export type MaterialAnalysisResult = typeof materialAnalysisResults.$inferSelect;
export type NewMaterialAnalysisResult = typeof materialAnalysisResults.$inferInsert;
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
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
  numeric,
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

// ============================================================
// AI Provider Infrastructure (Stage 7.1.2)
// ============================================================

export const aiProviderAttemptStatus = pgEnum("ai_provider_attempt_status", [
  "reserved",
  "submitted",
  "succeeded",
  "rejected",
  "failed",
  "unknown",
  "cancelled",
]);

export const aiProviderBudgetPeriodType = pgEnum("ai_provider_budget_period_type", [
  "daily",
  "monthly",
]);

export const aiProviderReservationStatus = pgEnum("ai_provider_reservation_status", [
  "active",
  "orphaned",
  "confirmed",
  "released",
]);

export const aiProviderReconciliationStatus = pgEnum("ai_provider_reconciliation_status", [
  "pending",
  "confirmed",
  "disputed",
]);

/**
 * Physical attempt for each provider call.
 * One job may have multiple attempts.
 */
export const aiProviderAttempts = pgTable(
  "ai_provider_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => materialProcessingJobs.id, { onDelete: "restrict" }),
    attemptNumber: integer("attempt_number").notNull().default(1),
    providerKey: varchar("provider_key", { length: 64 }).notNull(),
    providerVersion: text("provider_version").notNull(),
    modelId: varchar("model_id", { length: 128 }),
    status: aiProviderAttemptStatus("status").notNull().default("reserved"),
    providerOperationId: text("provider_operation_id"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    errorCode: varchar("error_code", { length: 64 }),
    errorMessage: varchar("error_message", { length: 500 }),
  },
  (table) => [
    check(
      "ai_provider_attempts_attempt_number_positive",
      sql`${table.attemptNumber} > 0`,
    ),
    uniqueIndex("ai_provider_attempts_job_attempt_unique")
      .on(table.jobId, table.attemptNumber),
    uniqueIndex("ai_provider_attempts_id_job_unique")
      .on(table.id, table.jobId),
    index("ai_provider_attempts_job_status_created")
      .on(table.jobId, table.status, table.createdAt),
    index("ai_provider_attempts_status_created")
      .on(table.status, table.createdAt),
  ],
);

/**
 * Owner-configured budget caps.
 * No lazy initialization — rows created only by explicit admin action.
 */
export const aiProviderBudgetLimits = pgTable(
  "ai_provider_budget_limits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    providerKey: varchar("provider_key", { length: 64 }).notNull(),
    periodType: aiProviderBudgetPeriodType("period_type").notNull(),
    periodStart: date("period_start").notNull(),
    limitAmountUsd: numeric("limit_amount_usd", { precision: 12, scale: 4 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull().default("USD"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check(
      "ai_provider_budget_limits_period_positive",
      sql`${table.limitAmountUsd} > 0`,
    ),
    /**
     * Monthly period must be the first day of the month.
     * PostgreSQL CHECK constraints cannot call functions, so we use
     * an expression that verifies period_start equals the first of its month.
     */
    sql`CONSTRAINT ai_provider_budget_limits_monthly_first_day CHECK (NOT (period_type = 'monthly' AND period_start != (period_start - (EXTRACT(DAY FROM period_start)::integer - 1))::date))`,
    uniqueIndex("ai_provider_budget_limits_provider_period_unique")
      .on(table.providerKey, table.periodType, table.periodStart),
    index("ai_provider_budget_limits_is_active_period")
      .on(table.isActive, table.periodStart),
  ],
);

/**
 * Financial reservations under each physical attempt.
 * Each attempt gets exactly one daily + one monthly reservation.
 * No cascade delete — financial history must be preserved.
 */
export const aiProviderBudgetReservations = pgTable(
  "ai_provider_budget_reservations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => aiProviderAttempts.id, { onDelete: "restrict" }),
    /**
     * Kept for query convenience. The referential integrity is enforced
     * by the composite FK "ai_provider_budget_reservations_attempt_job_fk"
     * which ensures job_id matches the job referenced by attempt_id.
     */
    jobId: uuid("job_id").notNull(),
    periodType: aiProviderBudgetPeriodType("period_type").notNull(),
    periodStart: date("period_start").notNull(),
    amountUsd: numeric("amount_usd", { precision: 12, scale: 4 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull().default("USD"),
    status: aiProviderReservationStatus("status").notNull().default("active"),
    actualCostUsd: numeric("actual_cost_usd", { precision: 12, scale: 4 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check(
      "ai_provider_budget_reservations_amount_positive",
      sql`${table.amountUsd} > 0`,
    ),
    /**
     * Monthly period must be the first day of the month.
     */
    sql`CONSTRAINT ai_provider_budget_reservations_monthly_first_day CHECK (NOT (period_type = 'monthly' AND period_start != (period_start - (EXTRACT(DAY FROM period_start)::integer - 1))::date))`,
    /**
     * Composite FK ensures job_id matches the job referenced by attempt_id.
     * Replaces the old independent job_id FK.
     */
    sql`CONSTRAINT ai_provider_budget_reservations_attempt_job_fk FOREIGN KEY (attempt_id, job_id) REFERENCES "ai_provider_attempts"(id, job_id) ON DELETE RESTRICT ON UPDATE no action`,
    uniqueIndex("ai_provider_budget_reservations_attempt_period_unique")
      .on(table.attemptId, table.periodType),
    index("ai_provider_budget_reservations_attempt_status")
      .on(table.attemptId, table.status),
    index("ai_provider_budget_reservations_status_period")
      .on(table.status, table.periodStart),
  ],
);

/**
 * Immutable append-only event log.
 */
export const aiProviderFinancialEvents = pgTable(
  "ai_provider_financial_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => aiProviderAttempts.id, { onDelete: "restrict" }),
    eventOrder: integer("event_order").notNull(),
    eventType: varchar("event_type", { length: 64 }).notNull(),
    operationId: text("operation_id").notNull(),
    amountUsd: numeric("amount_usd", { precision: 12, scale: 4 }),
    currency: varchar("currency", { length: 3 }).notNull().default("USD"),
    financialData: jsonb("financial_data"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("ai_provider_financial_events_attempt_operation_unique")
      .on(table.attemptId, table.operationId),
    uniqueIndex("ai_provider_financial_events_attempt_order_unique")
      .on(table.attemptId, table.eventOrder),
    index("ai_provider_financial_events_event_type_created")
      .on(table.eventType, table.createdAt),
  ],
);

/**
 * Manual financial reconciliation records.
 */
export const aiProviderReconciliations = pgTable(
  "ai_provider_reconciliations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => aiProviderAttempts.id, { onDelete: "restrict" }),
    reconciliationOperationId: text("reconciliation_operation_id").notNull(),
    actualCostUsd: numeric("actual_cost_usd", { precision: 12, scale: 4 }),
    currency: varchar("currency", { length: 3 }).notNull().default("USD"),
    providerBillingSource: varchar("provider_billing_source", { length: 64 }),
    status: aiProviderReconciliationStatus("status").notNull().default("pending"),
    evidence: jsonb("evidence"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("ai_provider_reconciliations_attempt_operation_unique")
      .on(table.attemptId, table.reconciliationOperationId),
    index("ai_provider_reconciliations_status_created")
      .on(table.status, table.createdAt),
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

// AI Provider Infrastructure types
export type AiProviderAttempt = typeof aiProviderAttempts.$inferSelect;
export type NewAiProviderAttempt = typeof aiProviderAttempts.$inferInsert;
export type AiProviderBudgetLimit = typeof aiProviderBudgetLimits.$inferSelect;
export type NewAiProviderBudgetLimit = typeof aiProviderBudgetLimits.$inferInsert;
export type AiProviderBudgetReservation = typeof aiProviderBudgetReservations.$inferSelect;
export type NewAiProviderBudgetReservation = typeof aiProviderBudgetReservations.$inferInsert;
export type AiProviderFinancialEvent = typeof aiProviderFinancialEvents.$inferSelect;
export type NewAiProviderFinancialEvent = typeof aiProviderFinancialEvents.$inferInsert;
export type AiProviderReconciliation = typeof aiProviderReconciliations.$inferSelect;
export type NewAiProviderReconciliation = typeof aiProviderReconciliations.$inferInsert;
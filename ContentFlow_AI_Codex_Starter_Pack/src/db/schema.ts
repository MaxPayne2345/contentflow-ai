import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgEnum,
  pgTable,
  timestamp,
  text,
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
    status: projectStatus("status").default("active").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_projects_workspace_created").on(table.workspaceId, table.createdAt),
    check("projects_title_length", sql`char_length(btrim(${table.title})) between 1 and 120`),
  ],
);

export type Project = typeof projects.$inferSelect;
export type NewProject = typeof projects.$inferInsert;
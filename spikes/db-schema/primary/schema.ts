// Revision 2 of the sampled tables. `run.mjs` makes revision 1 in scratch by removing the `patch_path` line.
// `orders` holds only the columns that the sampled operations need.
import { sql } from "drizzle-orm";
import { check, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const orders = sqliteTable("orders", {
  orderId: text("order_id").primaryKey(),
  repo: text().notNull(),
  state: text({ enum: ["open", "blocked", "merged", "cancelled"] }).notNull(),
});

export const homePatches = sqliteTable("home_patches", {
  orderId: text("order_id").primaryKey().references(() => orders.orderId),
  baseCommit: text("base_commit").notNull(),
  attemptId: text("attempt_id"),
  patchPath: text("patch_path"),
  readyAt: text("ready_at"),
  reviewed: integer({ mode: "boolean" }).notNull().default(false),
  proposedPath: text("proposed_path"),
  tree: text(),
}, (table) => [check("home_patches_reviewed", sql`${table.reviewed} IN (0, 1)`)]);

export const commandKeys = sqliteTable("command_keys", {
  command: text().notNull(),
  key: text().notNull(),
  result: text().notNull(),
  at: text().notNull(),
}, (table) => [primaryKey({ columns: [table.command, table.key] })]);

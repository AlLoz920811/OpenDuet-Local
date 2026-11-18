import {
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { Workflow } from "../../openduet/multiagent/contracts";
import { agents, users } from "./core";
import { jsonb } from "./json";

export const multiAgentRuns = pgTable(
  "multi_agent_runs",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: text("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    threadId: text("thread_id").notNull(),
    requestKey: text("request_key").notNull(),
    document: jsonb("document").$type<Workflow>().notNull(),
    lease: text("lease"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("multi_agent_runs_request_idx").on(
      table.ownerId,
      table.botId,
      table.threadId,
      table.requestKey,
    ),
    index("multi_agent_runs_owner_idx").on(table.ownerId, table.updatedAt),
  ],
);

/** Leases for the shared desktop and individual Office documents across workflows. */
export const multiAgentResources = pgTable("multi_agent_resources", {
  name: text("name").primaryKey(),
  lease: text("lease").notNull(),
  leaseUntil: timestamp("lease_until", { withTimezone: true }).notNull(),
});

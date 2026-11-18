CREATE TABLE "multi_agent_resources" (
	"name" text PRIMARY KEY NOT NULL,
	"lease" text NOT NULL,
	"lease_until" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "multi_agent_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"request_key" text NOT NULL,
	"document" jsonb NOT NULL,
	"lease" text,
	"lease_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "multi_agent_runs" ADD CONSTRAINT "multi_agent_runs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "multi_agent_runs" ADD CONSTRAINT "multi_agent_runs_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "multi_agent_runs_request_idx" ON "multi_agent_runs" USING btree ("owner_id","bot_id","thread_id","request_key");--> statement-breakpoint
CREATE INDEX "multi_agent_runs_owner_idx" ON "multi_agent_runs" USING btree ("owner_id","updated_at");
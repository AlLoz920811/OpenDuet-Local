CREATE TABLE "openduet_chat_job_events" (
	"id" text PRIMARY KEY NOT NULL,
	"job" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"resource" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "openduet_chat_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"bot" text NOT NULL,
	"thread" text NOT NULL,
	"client_key" text NOT NULL,
	"cohort" text NOT NULL,
	"labeled" boolean DEFAULT false NOT NULL,
	"prompt" text NOT NULL,
	"intent" text DEFAULT 'run' NOT NULL,
	"phase" text DEFAULT 'ready' NOT NULL,
	"answer" text,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "openduet_chat_jobs_thread_unique" UNIQUE("thread")
);
--> statement-breakpoint
ALTER TABLE "openduet_chat_job_events" ADD CONSTRAINT "openduet_chat_job_events_job_openduet_chat_jobs_id_fk" FOREIGN KEY ("job") REFERENCES "public"."openduet_chat_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "openduet_chat_jobs" ADD CONSTRAINT "openduet_chat_jobs_id_openduet_tasks_id_fk" FOREIGN KEY ("id") REFERENCES "public"."openduet_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "openduet_chat_jobs" ADD CONSTRAINT "openduet_chat_jobs_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_job_events_job_at" ON "openduet_chat_job_events" USING btree ("job","at");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_jobs_owner_key" ON "openduet_chat_jobs" USING btree ("owner","client_key");--> statement-breakpoint
CREATE INDEX "chat_jobs_board" ON "openduet_chat_jobs" USING btree ("owner","bot","created");
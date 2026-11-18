ALTER TABLE "routines" ALTER COLUMN "cron" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ALTER COLUMN "next_run_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "execution_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "run_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_schedule_kind" CHECK (num_nonnulls("routines"."cron", "routines"."run_at") = 1);
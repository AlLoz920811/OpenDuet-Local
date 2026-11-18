CREATE TABLE "outlook_memory_archives" (
	"memory_id" text PRIMARY KEY NOT NULL,
	"source_id" text NOT NULL,
	"state" text NOT NULL,
	"cursor" text,
	"imported_count" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease" text,
	"error" text,
	CONSTRAINT "outlook_memory_archives_source_id_unique" UNIQUE("source_id")
);
--> statement-breakpoint
CREATE TABLE "outlook_memory_messages" (
	"memory_id" text NOT NULL,
	"message_id" text NOT NULL,
	"received_at" timestamp with time zone,
	"message" jsonb NOT NULL,
	CONSTRAINT "outlook_memory_messages_memory_id_message_id_pk" PRIMARY KEY("memory_id","message_id")
);
--> statement-breakpoint
ALTER TABLE "outlook_memory_archives" ADD CONSTRAINT "outlook_memory_archives_memory_id_personal_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."personal_memories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outlook_memory_archives" ADD CONSTRAINT "outlook_memory_archives_source_id_memory_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."memory_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outlook_memory_messages" ADD CONSTRAINT "outlook_memory_messages_memory_id_outlook_memory_archives_memory_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."outlook_memory_archives"("memory_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outlook_memory_archives_due_idx" ON "outlook_memory_archives" USING btree ("state","next_attempt_at");--> statement-breakpoint
CREATE INDEX "outlook_memory_messages_order_idx" ON "outlook_memory_messages" USING btree ("memory_id","received_at" DESC NULLS LAST,"message_id");
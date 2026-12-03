CREATE TABLE "openduet_thread_history_index" (
	"owner" text NOT NULL,
	"thread" text NOT NULL,
	"source_at" timestamp with time zone,
	"indexed_at" timestamp with time zone,
	"retry_at" timestamp with time zone DEFAULT now() NOT NULL,
	"documents" text[] DEFAULT '{}' NOT NULL,
	"pending" text[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "openduet_thread_history_index_owner_thread_pk" PRIMARY KEY("owner","thread")
);

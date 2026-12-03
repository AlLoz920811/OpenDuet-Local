CREATE TABLE "openduet_workspace_command_receipts" (
	"owner" text NOT NULL,
	"bot" text NOT NULL,
	"key" text NOT NULL,
	"digest" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" jsonb,
	CONSTRAINT "openduet_workspace_command_receipts_owner_bot_key_pk" PRIMARY KEY("owner","bot","key")
);
--> statement-breakpoint
ALTER TABLE "openduet_workspace_command_receipts" ADD CONSTRAINT "openduet_workspace_command_receipts_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
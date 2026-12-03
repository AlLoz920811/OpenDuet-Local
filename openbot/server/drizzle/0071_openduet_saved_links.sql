CREATE TABLE "openduet_saved_links" (
	"owner_user_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"source_at" timestamp with time zone NOT NULL,
	"indexed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"links" jsonb NOT NULL,
	CONSTRAINT "openduet_saved_links_owner_user_id_channel_id_bot_id_pk" PRIMARY KEY("owner_user_id","channel_id","bot_id")
);
--> statement-breakpoint
ALTER TABLE "openduet_saved_links" ADD CONSTRAINT "openduet_saved_links_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "openduet_saved_links" ADD CONSTRAINT "openduet_saved_links_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "openduet_saved_links" ADD CONSTRAINT "openduet_saved_links_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
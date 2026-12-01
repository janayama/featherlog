ALTER TABLE "newsletters" ADD COLUMN "scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "newsletters" ADD COLUMN "scheduled_label" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "integrations_can_send_newsletters" boolean DEFAULT false NOT NULL;
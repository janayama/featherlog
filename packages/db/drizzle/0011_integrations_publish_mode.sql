ALTER TABLE "workspaces" ADD COLUMN "integrations_publish_mode" text DEFAULT 'review' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "integrations_publish_delay_hours" integer DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "integrations_publish_notice_to" text DEFAULT 'members' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "integrations_publish_notice_emails" text[] DEFAULT ARRAY[]::text[] NOT NULL;--> statement-breakpoint
UPDATE "workspaces" SET "integrations_publish_mode" = 'direct' WHERE "integrations_can_publish";

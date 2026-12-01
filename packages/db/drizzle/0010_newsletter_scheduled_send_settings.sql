ALTER TABLE "newsletter_settings" ADD COLUMN "scheduled_send_delay_hours" integer DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE "newsletter_settings" ADD COLUMN "scheduled_notice_to" text DEFAULT 'members' NOT NULL;--> statement-breakpoint
ALTER TABLE "newsletter_settings" ADD COLUMN "scheduled_notice_emails" text[] DEFAULT ARRAY[]::text[] NOT NULL;
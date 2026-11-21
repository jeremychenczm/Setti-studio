ALTER TABLE "projects" ADD COLUMN "currency" text DEFAULT 'USD' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "default_markup_bps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_currency_valid" CHECK ("projects"."currency" IN ('USD', 'EUR', 'GBP', 'CAD', 'AUD'));
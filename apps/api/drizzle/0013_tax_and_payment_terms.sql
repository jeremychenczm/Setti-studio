ALTER TABLE "items" ADD COLUMN "taxable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "items" SET "taxable" = true WHERE "type" IN ('product', 'work');--> statement-breakpoint
ALTER TABLE "items" ALTER COLUMN "taxable" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "payment_terms" jsonb;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "tax_rate_bps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_product_terms_fixed" CHECK ("items"."type" <> 'product' OR "items"."payment_terms" IS NULL);--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_tax_rate_range" CHECK ("projects"."tax_rate_bps" BETWEEN 0 AND 5000);

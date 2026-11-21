ALTER TABLE "areas" DROP CONSTRAINT "areas_project_name_unique";--> statement-breakpoint
ALTER TABLE "items" ALTER COLUMN "unit_cost_cents" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "items" ALTER COLUMN "unit_price_cents" SET DATA TYPE bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "areas_project_name_unique" ON "areas" USING btree ("project_id",lower("name"));
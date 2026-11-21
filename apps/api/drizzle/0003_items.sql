CREATE TABLE "areas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"studio_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "areas_project_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "areas_project_id_unique" UNIQUE("project_id","id")
);
--> statement-breakpoint
CREATE TABLE "item_placements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"studio_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"area_id" uuid,
	"quantity_milli" integer NOT NULL,
	CONSTRAINT "item_placements_item_area_unique" UNIQUE NULLS NOT DISTINCT("item_id","area_id"),
	CONSTRAINT "item_placements_quantity_positive" CHECK ("item_placements"."quantity_milli" > 0)
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"studio_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"unit" text DEFAULT 'ea' NOT NULL,
	"unit_cost_cents" integer,
	"unit_price_cents" integer,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"specs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"removed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "items_type_valid" CHECK ("items"."type" IN ('product', 'work', 'service', 'allowance')),
	CONSTRAINT "items_cost_only_for_goods" CHECK ("items"."type" IN ('product', 'work') OR "items"."unit_cost_cents" IS NULL),
	CONSTRAINT "items_amounts_not_negative" CHECK (coalesce("items"."unit_cost_cents", 0) >= 0 AND coalesce("items"."unit_price_cents", 0) >= 0)
);
--> statement-breakpoint
ALTER TABLE "areas" ADD CONSTRAINT "areas_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "areas" ADD CONSTRAINT "areas_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_placements" ADD CONSTRAINT "item_placements_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_placements" ADD CONSTRAINT "item_placements_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_placements" ADD CONSTRAINT "item_placements_area_in_project_fk" FOREIGN KEY ("project_id","area_id") REFERENCES "public"."areas"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "items_project_idx" ON "items" USING btree ("project_id","created_at");
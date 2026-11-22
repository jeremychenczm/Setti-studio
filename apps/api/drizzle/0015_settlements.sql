CREATE TABLE "payment_settlement_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"studio_id" uuid NOT NULL,
	"settlement_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"node_key" text NOT NULL,
	"item_name" text NOT NULL,
	"node_label" text NOT NULL,
	"basis_version" integer NOT NULL,
	"basis_amount" bigint NOT NULL,
	"target" bigint NOT NULL,
	"held" bigint NOT NULL,
	"paid" bigint NOT NULL,
	"kind" text NOT NULL,
	"amount" bigint NOT NULL,
	"kept" bigint DEFAULT 0 NOT NULL,
	"kept_reason" text,
	"operation_id" uuid,
	"request_id" uuid,
	"done_at" timestamp with time zone,
	"retried_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_settlement_steps_kind_valid" CHECK ("payment_settlement_steps"."kind" IN ('release', 'limit', 'rehold', 'refund', 'collect')),
	CONSTRAINT "payment_settlement_steps_amounts" CHECK ("payment_settlement_steps"."amount" >= 0 AND "payment_settlement_steps"."kept" >= 0 AND "payment_settlement_steps"."kept" <= "payment_settlement_steps"."amount")
);
--> statement-breakpoint
CREATE TABLE "payment_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"studio_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"status" text DEFAULT 'settling' NOT NULL,
	"client_key" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "payment_settlements_version_unique" UNIQUE("project_id","version_number"),
	CONSTRAINT "payment_settlements_status_valid" CHECK ("payment_settlements"."status" IN ('settling', 'settled', 'superseded'))
);
--> statement-breakpoint
ALTER TABLE "payment_requests" ADD COLUMN "difference" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_settlement_steps" ADD CONSTRAINT "payment_settlement_steps_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_settlement_steps" ADD CONSTRAINT "payment_settlement_steps_settlement_id_payment_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."payment_settlements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_settlement_steps" ADD CONSTRAINT "payment_settlement_steps_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_settlement_steps" ADD CONSTRAINT "payment_settlement_steps_operation_id_payment_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."payment_operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_settlement_steps" ADD CONSTRAINT "payment_settlement_steps_request_id_payment_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."payment_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_settlements" ADD CONSTRAINT "payment_settlements_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_settlements" ADD CONSTRAINT "payment_settlements_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_settlements" ADD CONSTRAINT "payment_settlements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_settlement_steps_part_idx" ON "payment_settlement_steps" USING btree ("item_id","node_key");
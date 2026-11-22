CREATE TABLE "payment_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"studio_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"node_key" text NOT NULL,
	"item_name" text NOT NULL,
	"item_type" text NOT NULL,
	"node_label" text NOT NULL,
	"method" text NOT NULL,
	"amount" bigint NOT NULL,
	"version_number" integer NOT NULL,
	"basis_amount" bigint NOT NULL,
	CONSTRAINT "payment_allocations_amount_positive" CHECK ("payment_allocations"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "payment_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"studio_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"statement" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "payment_methods_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "payment_methods_kind_valid" CHECK ("payment_methods"."kind" IN ('wallet', 'card', 'bank'))
);
--> statement-breakpoint
CREATE TABLE "payment_operations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"studio_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"provider" text NOT NULL,
	"method_id" uuid,
	"parent_id" uuid,
	"via_checkout" boolean DEFAULT false NOT NULL,
	"save_method" boolean DEFAULT false NOT NULL,
	"amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"checkout_ref" text,
	"provider_ref" text,
	"buyer_data" jsonb,
	"item_id" uuid,
	"node_key" text,
	"slot" text,
	"expires_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"fee" bigint,
	"net" bigint,
	"reason" text,
	"failure_code" text,
	"failure_message" text,
	"client_key" text,
	"requested_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "payment_operations_client_key_unique" UNIQUE("studio_id","client_key"),
	CONSTRAINT "payment_operations_kind_valid" CHECK ("payment_operations"."kind" IN ('save_method', 'hold', 'charge', 'capture', 'release', 'refund')),
	CONSTRAINT "payment_operations_status_valid" CHECK ("payment_operations"."status" IN ('pending', 'processing', 'needs_buyer', 'succeeded', 'failed', 'unknown', 'needs_review')),
	CONSTRAINT "payment_operations_slot_valid" CHECK ("payment_operations"."slot" IS NULL OR "payment_operations"."slot" IN ('live', 'renewing')),
	CONSTRAINT "payment_operations_amount_not_negative" CHECK ("payment_operations"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payment_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"studio_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"node_key" text NOT NULL,
	"item_name" text NOT NULL,
	"node_label" text NOT NULL,
	"amount" bigint NOT NULL,
	"version_number" integer NOT NULL,
	"operation_id" uuid,
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "provider_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operation_id" uuid,
	"provider" text NOT NULL,
	"call" text NOT NULL,
	"http_status" integer,
	"request_id" text,
	"debug_id" text,
	"request" jsonb,
	"response" jsonb,
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_operation_id_payment_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."payment_operations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_operations" ADD CONSTRAINT "payment_operations_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_operations" ADD CONSTRAINT "payment_operations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_operations" ADD CONSTRAINT "payment_operations_method_id_payment_methods_id_fk" FOREIGN KEY ("method_id") REFERENCES "public"."payment_methods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_operations" ADD CONSTRAINT "payment_operations_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_operation_id_payment_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."payment_operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_allocations_item_idx" ON "payment_allocations" USING btree ("item_id","node_key");--> statement-breakpoint
CREATE INDEX "payment_operations_project_idx" ON "payment_operations" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_operations_one_live_hold" ON "payment_operations" USING btree ("item_id","node_key","slot") WHERE "payment_operations"."item_id" IS NOT NULL AND "payment_operations"."ended_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_requests_one_open" ON "payment_requests" USING btree ("item_id","node_key") WHERE "payment_requests"."paid_at" IS NULL AND "payment_requests"."cancelled_at" IS NULL;--> statement-breakpoint
UPDATE "items" SET "payment_terms" = '[{"key":"deposit","label":"Deposit","percentBps":3000},{"key":"progress","label":"Progress","percentBps":4000},{"key":"completion","label":"Completion","percentBps":3000}]'::jsonb WHERE "type" = 'work' AND "payment_terms" IS NULL;--> statement-breakpoint
UPDATE "items" SET "payment_terms" = '[{"key":"full","label":"Full payment","percentBps":10000}]'::jsonb WHERE "type" IN ('service', 'allowance') AND "payment_terms" IS NULL;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_terms_stored" CHECK ("items"."type" = 'product' OR "items"."payment_terms" IS NOT NULL);
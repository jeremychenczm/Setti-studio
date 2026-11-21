CREATE TABLE "portal_version_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	CONSTRAINT "portal_version_images_position_unique" UNIQUE("version_id","position")
);
--> statement-breakpoint
CREATE TABLE "portal_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"studio_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"snapshot" text NOT NULL,
	"snapshot_hash" text NOT NULL,
	"item_count" integer NOT NULL,
	"total" bigint NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"sent_by" uuid NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"signed_at" timestamp with time zone,
	"withdrawn_at" timestamp with time zone,
	CONSTRAINT "portal_versions_number_unique" UNIQUE("project_id","number"),
	CONSTRAINT "portal_versions_status_valid" CHECK ("portal_versions"."status" IN ('pending', 'signed', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "portal_version_images" ADD CONSTRAINT "portal_version_images_version_id_portal_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."portal_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_versions" ADD CONSTRAINT "portal_versions_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_versions" ADD CONSTRAINT "portal_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_versions" ADD CONSTRAINT "portal_versions_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_versions_one_pending" ON "portal_versions" USING btree ("project_id") WHERE "portal_versions"."status" = 'pending';
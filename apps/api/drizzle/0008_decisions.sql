CREATE TABLE "portal_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"comment" text DEFAULT '' NOT NULL,
	"decided_by" uuid NOT NULL,
	"decided_by_name" text NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	CONSTRAINT "portal_decisions_item_unique" UNIQUE("version_id","item_id"),
	CONSTRAINT "portal_decisions_kind_valid" CHECK ("portal_decisions"."decision" IN ('approved', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "portal_signatures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"signer_id" uuid NOT NULL,
	"name" text NOT NULL,
	"account_email" text NOT NULL,
	"invited_email" text NOT NULL,
	"statement" text NOT NULL,
	"signed_at" timestamp with time zone NOT NULL,
	"ip" text NOT NULL,
	"user_agent" text NOT NULL,
	"snapshot_hash" text NOT NULL,
	"decisions" text NOT NULL,
	"receipt_hash" text NOT NULL,
	CONSTRAINT "portal_signatures_version_id_unique" UNIQUE("version_id")
);
--> statement-breakpoint
ALTER TABLE "portal_decisions" ADD CONSTRAINT "portal_decisions_version_id_portal_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."portal_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_decisions" ADD CONSTRAINT "portal_decisions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_signatures" ADD CONSTRAINT "portal_signatures_version_id_portal_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."portal_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_signatures" ADD CONSTRAINT "portal_signatures_signer_id_users_id_fk" FOREIGN KEY ("signer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
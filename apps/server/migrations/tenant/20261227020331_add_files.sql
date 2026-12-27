CREATE TABLE "files" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"purpose" text NOT NULL,
	"name" text NOT NULL,
	"status" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"upload_id" text,
	"version_id" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"attached_at" timestamp (3) with time zone,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" uuid,
	"purged_at" timestamp (3) with time zone,
	CONSTRAINT "files_status_ck" CHECK ("files"."status" IN ('uploading', 'available', 'purging', 'purged')),
	CONSTRAINT "files_size_ck" CHECK ("files"."size_bytes" >= 0),
	CONSTRAINT "files_name_ck" CHECK (char_length("files"."name") BETWEEN 1 AND 200),
	CONSTRAINT "files_version_ck" CHECK ("files"."status" <> 'available' OR "files"."version_id" IS NOT NULL),
	CONSTRAINT "files_attached_ck" CHECK ("files"."attached_at" IS NULL OR "files"."status" <> 'uploading')
);
--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_deleted_by_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "files_purge_ix" ON "files" USING btree ("id") WHERE "files"."status" <> 'purged' AND ("files"."deleted_at" IS NOT NULL OR "files"."attached_at" IS NULL);--> statement-breakpoint
CREATE INDEX "files_size_ix" ON "files" USING btree ("size_bytes") WHERE "files"."status" <> 'purged';--> statement-breakpoint
CREATE INDEX "files_unattached_ix" ON "files" USING btree ("created_by","created_at") WHERE "files"."attached_at" IS NULL;
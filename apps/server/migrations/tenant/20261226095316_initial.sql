CREATE TABLE "tenant_info" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"schema_version" bigint,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);

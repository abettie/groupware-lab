CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'provisioning' NOT NULL,
	"initial_admin" jsonb,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "tenants_code_uq" UNIQUE("code"),
	CONSTRAINT "tenants_code_ck" CHECK ("tenants"."code" ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'),
	CONSTRAINT "tenants_name_ck" CHECK (char_length("tenants"."name") BETWEEN 1 AND 100),
	CONSTRAINT "tenants_status_ck" CHECK ("tenants"."status" IN ('provisioning', 'active', 'suspended'))
);

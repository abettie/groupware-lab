CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"action" text NOT NULL,
	"target_type" text,
	"target_id" uuid,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"request_id" uuid NOT NULL,
	"ip_address" "inet",
	CONSTRAINT "audit_logs_actor_type_ck" CHECK ("audit_logs"."actor_type" IN ('user', 'system', 'ops', 'anonymous')),
	CONSTRAINT "audit_logs_actor_id_ck" CHECK (("audit_logs"."actor_type" = 'user') = ("audit_logs"."actor_id" IS NOT NULL)),
	CONSTRAINT "audit_logs_action_ck" CHECK ("audit_logs"."action" ~ '^[a-z][a-z_]*[.][a-z][a-z_]*$'),
	CONSTRAINT "audit_logs_target_ck" CHECK ("audit_logs"."target_id" IS NULL OR "audit_logs"."target_type" IS NOT NULL),
	CONSTRAINT "audit_logs_detail_ck" CHECK (jsonb_typeof("audit_logs"."detail") = 'object')
);
--> statement-breakpoint
CREATE INDEX "audit_logs_occurred_at_ix" ON "audit_logs" USING btree ("occurred_at","id");
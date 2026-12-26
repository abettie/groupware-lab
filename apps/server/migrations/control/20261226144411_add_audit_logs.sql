CREATE TABLE "control_audit_logs" (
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
	CONSTRAINT "control_audit_logs_actor_type_ck" CHECK ("control_audit_logs"."actor_type" IN ('system_admin', 'system', 'ops', 'anonymous')),
	CONSTRAINT "control_audit_logs_actor_id_ck" CHECK (("control_audit_logs"."actor_type" = 'system_admin') = ("control_audit_logs"."actor_id" IS NOT NULL)),
	CONSTRAINT "control_audit_logs_action_ck" CHECK ("control_audit_logs"."action" ~ '^[a-z][a-z_]*[.][a-z][a-z_]*$'),
	CONSTRAINT "control_audit_logs_target_ck" CHECK ("control_audit_logs"."target_id" IS NULL OR "control_audit_logs"."target_type" IS NOT NULL),
	CONSTRAINT "control_audit_logs_detail_ck" CHECK (jsonb_typeof("control_audit_logs"."detail") = 'object')
);
--> statement-breakpoint
CREATE INDEX "control_audit_logs_occurred_at_ix" ON "control_audit_logs" USING btree ("occurred_at","id");
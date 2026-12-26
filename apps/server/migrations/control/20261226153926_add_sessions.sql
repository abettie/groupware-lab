CREATE TABLE "auth_throttles" (
	"key_hash" "bytea" PRIMARY KEY NOT NULL,
	"attempt_count" integer NOT NULL,
	"window_started_at" timestamp (3) with time zone NOT NULL,
	"blocked_until" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_throttles_key_hash_ck" CHECK (octet_length("auth_throttles"."key_hash") = 32),
	CONSTRAINT "auth_throttles_attempt_count_ck" CHECK ("auth_throttles"."attempt_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" "bytea" PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"session_stamp" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "sessions_token_hash_ck" CHECK (octet_length("sessions"."token_hash") = 32)
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_throttles_window_started_at_ix" ON "auth_throttles" USING btree ("window_started_at");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_ix" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "sessions_tenant_user_ix" ON "sessions" USING btree ("tenant_id","user_id");
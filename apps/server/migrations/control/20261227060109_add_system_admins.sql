CREATE TABLE "system_admin_credentials" (
	"system_admin_id" uuid PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"session_stamp" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "system_admin_credentials_password_hash_ck" CHECK (starts_with("system_admin_credentials"."password_hash", '$argon2id$'))
);
--> statement-breakpoint
CREATE TABLE "system_admin_tokens" (
	"system_admin_id" uuid PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "system_admin_tokens_token_hash_uq" UNIQUE("token_hash"),
	CONSTRAINT "system_admin_tokens_token_hash_ck" CHECK (octet_length("system_admin_tokens"."token_hash") = 32),
	CONSTRAINT "system_admin_tokens_purpose_ck" CHECK ("system_admin_tokens"."purpose" IN ('initial', 'reset'))
);
--> statement-breakpoint
CREATE TABLE "system_admins" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"login_id" text NOT NULL,
	"email" text NOT NULL,
	"disabled_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "system_admins_login_id_uq" UNIQUE("login_id"),
	CONSTRAINT "system_admins_login_id_ck" CHECK ("system_admins"."login_id" ~ '^[a-z0-9._-]{3,64}$'),
	CONSTRAINT "system_admins_email_ck" CHECK (char_length("system_admins"."email") BETWEEN 3 AND 254)
);
--> statement-breakpoint
CREATE TABLE "system_sessions" (
	"token_hash" "bytea" PRIMARY KEY NOT NULL,
	"system_admin_id" uuid NOT NULL,
	"session_stamp" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "system_sessions_token_hash_ck" CHECK (octet_length("system_sessions"."token_hash") = 32)
);
--> statement-breakpoint
ALTER TABLE "system_admin_credentials" ADD CONSTRAINT "system_admin_credentials_system_admin_fk" FOREIGN KEY ("system_admin_id") REFERENCES "public"."system_admins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_admin_tokens" ADD CONSTRAINT "system_admin_tokens_system_admin_fk" FOREIGN KEY ("system_admin_id") REFERENCES "public"."system_admins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_sessions" ADD CONSTRAINT "system_sessions_system_admin_fk" FOREIGN KEY ("system_admin_id") REFERENCES "public"."system_admins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "system_sessions_expires_at_ix" ON "system_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "system_sessions_system_admin_id_ix" ON "system_sessions" USING btree ("system_admin_id");
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"login_id" text NOT NULL,
	"display_name" text NOT NULL,
	"email" text NOT NULL,
	"disabled_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "users_login_id_uq" UNIQUE("login_id"),
	CONSTRAINT "users_login_id_ck" CHECK ("users"."login_id" ~ '^[a-z0-9._-]{3,64}$'),
	CONSTRAINT "users_display_name_ck" CHECK (char_length("users"."display_name") BETWEEN 1 AND 100),
	CONSTRAINT "users_email_ck" CHECK (char_length("users"."email") BETWEEN 3 AND 254)
);
--> statement-breakpoint
CREATE TABLE "user_credentials" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"session_stamp" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_credentials_password_hash_ck" CHECK (starts_with("user_credentials"."password_hash", '$argon2id$'))
);
--> statement-breakpoint
ALTER TABLE "user_credentials" ADD CONSTRAINT "user_credentials_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
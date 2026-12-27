CREATE TABLE "user_tokens" (
	"user_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_tokens_user_purpose_pk" PRIMARY KEY("user_id","purpose"),
	CONSTRAINT "user_tokens_token_hash_uq" UNIQUE("token_hash"),
	CONSTRAINT "user_tokens_token_hash_ck" CHECK (octet_length("user_tokens"."token_hash") = 32),
	CONSTRAINT "user_tokens_purpose_ck" CHECK ("user_tokens"."purpose" IN ('initial', 'reset'))
);
--> statement-breakpoint
ALTER TABLE "user_tokens" ADD CONSTRAINT "user_tokens_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
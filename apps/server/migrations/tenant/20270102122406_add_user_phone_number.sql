ALTER TABLE "users" ADD COLUMN "phone_number" text;--> statement-breakpoint
CREATE INDEX "users_email_lower_ix" ON "users" USING btree (lower("email"));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_phone_number_ck" CHECK ("users"."phone_number" ~ '^[0-9+() -]{1,30}$');
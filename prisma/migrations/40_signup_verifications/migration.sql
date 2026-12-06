-- Email + password signup verification codes (sent via Gmail SMTP).
-- One active code per email address; the hash is an HMAC, never the code.
-- Run with: prisma migrate deploy  OR  apply manually via psql / Supabase SQL editor

CREATE TABLE IF NOT EXISTS "signup_verifications" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "email" VARCHAR(255) NOT NULL,
  "user_id" UUID NOT NULL,
  "code_hash" VARCHAR(128) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "sent_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "expires_at" TIMESTAMPTZ NOT NULL,
  "consumed_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signup_verifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "signup_verifications_email_key"
  ON "signup_verifications" ("email");

CREATE INDEX IF NOT EXISTS "signup_verifications_expires_at_idx"
  ON "signup_verifications" ("expires_at");

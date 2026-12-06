-- Password reset verification codes (sent via Gmail SMTP) plus the short-lived
-- reset token issued after a correct code. Hash-only storage.
-- Run with: prisma migrate deploy  OR  apply manually via psql / Supabase SQL editor

CREATE TABLE IF NOT EXISTS "password_reset_verifications" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "email" VARCHAR(255) NOT NULL,
  "user_id" UUID NOT NULL,
  "code_hash" VARCHAR(128) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "sent_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "expires_at" TIMESTAMPTZ NOT NULL,
  "reset_token_hash" VARCHAR(128),
  "reset_token_expires_at" TIMESTAMPTZ,
  "verified_at" TIMESTAMPTZ,
  "consumed_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "password_reset_verifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "password_reset_verifications_email_key"
  ON "password_reset_verifications" ("email");

CREATE INDEX IF NOT EXISTS "password_reset_verifications_expires_at_idx"
  ON "password_reset_verifications" ("expires_at");

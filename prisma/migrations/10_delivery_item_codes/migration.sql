-- Per-item account codes and descriptions for deliveries.
-- Run with: prisma migrate deploy  OR  apply manually via psql / Supabase SQL editor

ALTER TABLE "delivery_items"
  ADD COLUMN IF NOT EXISTS "item_description" VARCHAR(255);

ALTER TABLE "delivery_items"
  ADD COLUMN IF NOT EXISTS "item_code" VARCHAR(255);

CREATE UNIQUE INDEX IF NOT EXISTS "delivery_items_item_code_key"
  ON "delivery_items"("item_code");

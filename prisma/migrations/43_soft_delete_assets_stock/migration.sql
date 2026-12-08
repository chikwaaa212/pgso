-- Soft delete for assets and stock (inventory) rows.
-- Deleted rows stay in the database so history keeps resolving, but every
-- registry, ledger, pick-list, report, count, and scan hides them.
ALTER TABLE "assets"
  ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;

ALTER TABLE "inventory"
  ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS "assets_deleted_at_idx" ON "assets"("deleted_at");
CREATE INDEX IF NOT EXISTS "inventory_deleted_at_idx" ON "inventory"("deleted_at");

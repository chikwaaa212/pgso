-- Account codes may repeat, so their legacy mirror `assets.property_number`
-- can no longer be unique. `qr_code` remains the unique Property No.
DROP INDEX IF EXISTS "assets_property_number_key";

CREATE INDEX IF NOT EXISTS "assets_property_number_idx" ON "assets"("property_number");

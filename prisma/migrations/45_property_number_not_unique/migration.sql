-- Property No./QR values entered by users may repeat, so `assets.qr_code`
-- is no longer unique. The asset UUID remains the unique identity.
DROP INDEX IF EXISTS "assets_qr_code_key";

CREATE INDEX IF NOT EXISTS "assets_qr_code_idx" ON "assets"("qr_code");

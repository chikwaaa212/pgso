-- Rename the legacy asset status 'retired' to 'disposed'.
-- 'disposed' is now the canonical status set when a disposal request is
-- approved. 'retired' is still accepted on import/edit and folded forward by
-- normalizeStatusInput() in src/app/personnel/assets/actions.ts, so old
-- workbooks and links keep working until this migration has been applied.
-- Run with: prisma migrate deploy  OR  apply manually via psql / Supabase SQL editor

UPDATE "assets"
SET "status" = 'disposed'
WHERE LOWER(TRIM("status")) = 'retired';

-- Account codes typed by users are not unique: the same code may appear on
-- several delivered lines, deliveries, and asset records. Drop the unique
-- constraint on delivered item codes. The plain lookup index is kept.
DROP INDEX IF EXISTS "delivery_items_item_code_key";

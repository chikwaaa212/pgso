-- PPMP deterministic Phase 1: editable header synonyms, layout fingerprints,
-- review previews, fund on normalized lines, and configurable validation /
-- analytics thresholds. No AI/LLM columns are added.

-- 1. Editable header dictionary. `normalized` is the alnum-only header text
--    produced by normalizeHeader(); `field` is a parser canonical field.
CREATE TABLE IF NOT EXISTS "ppmp_header_synonyms" (
    "id" UUID NOT NULL,
    "field" VARCHAR(40) NOT NULL,
    "header_label" VARCHAR(200) NOT NULL,
    "normalized" VARCHAR(200) NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ppmp_header_synonyms_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ppmp_header_synonyms_normalized_key"
    ON "ppmp_header_synonyms"("normalized");
CREATE INDEX IF NOT EXISTS "ppmp_header_synonyms_field_idx"
    ON "ppmp_header_synonyms"("field");

-- 2. Layout fingerprint + approved sample rows per saved mapping.
ALTER TABLE "ppmp_office_mappings"
    ADD COLUMN IF NOT EXISTS "layout_fingerprint" VARCHAR(64);
ALTER TABLE "ppmp_office_mappings"
    ADD COLUMN IF NOT EXISTS "sample_rows" JSONB;
CREATE INDEX IF NOT EXISTS "ppmp_office_mappings_layout_fingerprint_idx"
    ON "ppmp_office_mappings"("layout_fingerprint");

-- 3. Fund/source-of-funds is part of the normalized line model.
ALTER TABLE "ppmp_procurement_lines"
    ADD COLUMN IF NOT EXISTS "fund" VARCHAR(160);

-- 4. Deterministic findings saved with the run.
ALTER TABLE "ppmp_analysis_runs"
    ADD COLUMN IF NOT EXISTS "large_lots" JSONB;
ALTER TABLE "ppmp_analysis_runs"
    ADD COLUMN IF NOT EXISTS "vague_descriptions" JSONB;

-- 5. Editable thresholds. Defaults are data, not legal conclusions.
ALTER TABLE "ppmp_procurement_settings"
    ADD COLUMN IF NOT EXISTS "line_tolerance_pct" DOUBLE PRECISION NOT NULL DEFAULT 1;
ALTER TABLE "ppmp_procurement_settings"
    ADD COLUMN IF NOT EXISTS "line_tolerance_min_cents" INTEGER NOT NULL DEFAULT 100;
ALTER TABLE "ppmp_procurement_settings"
    ADD COLUMN IF NOT EXISTS "large_lot_cents" INTEGER NOT NULL DEFAULT 50000000;
ALTER TABLE "ppmp_procurement_settings"
    ADD COLUMN IF NOT EXISTS "outlier_min_lines" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "ppmp_procurement_settings"
    ADD COLUMN IF NOT EXISTS "office_aliases" JSONB;
ALTER TABLE "ppmp_procurement_settings"
    ADD COLUMN IF NOT EXISTS "vague_terms" JSONB;

UPDATE "ppmp_procurement_settings"
SET "vague_terms" = '["goods","supplies","materials","items","equipment","miscellaneous","others","various","consumables","office supplies"]'::jsonb
WHERE "vague_terms" IS NULL;

-- 5. Seed common header spellings so the review screen can show and extend
--    the dictionary immediately. Code still falls back to the built-in aliases.
INSERT INTO "ppmp_header_synonyms" ("id", "field", "header_label", "normalized")
VALUES
  (gen_random_uuid(), 'description', 'General Description', 'generaldescription'),
  (gen_random_uuid(), 'description', 'Item Description', 'itemdescription'),
  (gen_random_uuid(), 'description', 'Particulars', 'particulars'),
  (gen_random_uuid(), 'quantity_text', 'Quantity and Size', 'quantityandsize'),
  (gen_random_uuid(), 'qty', 'Qty', 'qty'),
  (gen_random_uuid(), 'unit', 'Unit', 'unit'),
  (gen_random_uuid(), 'unit', 'UOM', 'uom'),
  (gen_random_uuid(), 'price', 'Unit Price', 'unitprice'),
  (gen_random_uuid(), 'price', 'Estimated Unit Cost', 'estimatedunitcost'),
  (gen_random_uuid(), 'total', 'Total ABC', 'totalabc'),
  (gen_random_uuid(), 'total', 'Amount', 'amount'),
  (gen_random_uuid(), 'total', 'Halaga', 'halaga'),
  (gen_random_uuid(), 'mode', 'Mode of Procurement', 'modeofprocurement'),
  (gen_random_uuid(), 'mode', 'Recommended Mode', 'recommendedmode'),
  (gen_random_uuid(), 'start', 'Start of Procurement', 'startofprocurement'),
  (gen_random_uuid(), 'end', 'End of Procurement', 'endofprocurement'),
  (gen_random_uuid(), 'office', 'Office', 'office'),
  (gen_random_uuid(), 'office', 'End User', 'enduser'),
  (gen_random_uuid(), 'pap', 'PAP Code', 'papcode'),
  (gen_random_uuid(), 'uacs', 'UACS Code', 'uacscode'),
  (gen_random_uuid(), 'source_funds', 'Source of Funds', 'sourceoffunds'),
  (gen_random_uuid(), 'source_funds', 'Fund', 'fund'),
  (gen_random_uuid(), 'source_funds', 'Fund Source', 'fundsource')
ON CONFLICT ("normalized") DO NOTHING;

-- PPMP procurement analysis: office mappings, category risk, configurable
-- settings, analysis runs, and the normalized line table.

CREATE TABLE "ppmp_office_mappings" (
    "id" UUID NOT NULL,
    "office_key" VARCHAR(160) NOT NULL,
    "office_name" VARCHAR(200),
    "header_map" JSONB NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ,
    CONSTRAINT "ppmp_office_mappings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ppmp_office_mappings_office_key_key" ON "ppmp_office_mappings"("office_key");

CREATE TABLE "ppmp_category_risk" (
    "id" UUID NOT NULL,
    "category_key" VARCHAR(200) NOT NULL,
    "category_name" VARCHAR(200) NOT NULL,
    "supply_risk" INTEGER NOT NULL DEFAULT 3,
    "notes" TEXT,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ,
    CONSTRAINT "ppmp_category_risk_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ppmp_category_risk_category_key_key" ON "ppmp_category_risk"("category_key");

CREATE TABLE "ppmp_procurement_settings" (
    "version" INTEGER NOT NULL,
    "price_outlier_pct" DOUBLE PRECISION NOT NULL DEFAULT 20,
    "pareto_a_pct" DOUBLE PRECISION NOT NULL DEFAULT 80,
    "pareto_b_pct" DOUBLE PRECISION NOT NULL DEFAULT 95,
    "kraljic_spend_pct" DOUBLE PRECISION NOT NULL DEFAULT 80,
    "q4_bunch_threshold_pct" DOUBLE PRECISION NOT NULL DEFAULT 40,
    "splitting_min_count" INTEGER NOT NULL DEFAULT 3,
    "splitting_max_amount_cents" INTEGER NOT NULL DEFAULT 5000000,
    "mode_rules" JSONB NOT NULL,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ppmp_procurement_settings_pkey" PRIMARY KEY ("version")
);

CREATE TABLE "ppmp_analysis_runs" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "fiscal_year" INTEGER,
    "office_scope" VARCHAR(160),
    "file_ids" JSONB NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'succeeded',
    "error_message" TEXT,
    "settings" JSONB NOT NULL,
    "summary" JSONB NOT NULL,
    "pareto" JSONB NOT NULL,
    "kraljic" JSONB NOT NULL,
    "consolidation" JSONB NOT NULL,
    "outliers" JSONB NOT NULL,
    "schedule" JSONB NOT NULL,
    "splitting" JSONB NOT NULL,
    "aggregates" JSONB,
    "data_quality" JSONB NOT NULL,
    "flagged" JSONB,
    "limitations" JSONB NOT NULL,
    "narrative" JSONB,
    "narrative_model" VARCHAR(120),
    "created_at" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ,
    CONSTRAINT "ppmp_analysis_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ppmp_analysis_runs_user_id_created_at_idx" ON "ppmp_analysis_runs"("user_id", "created_at" DESC);

CREATE TABLE "ppmp_procurement_lines" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "office" VARCHAR(200),
    "pap_code" VARCHAR(120),
    "uacs_code" VARCHAR(120),
    "item" TEXT NOT NULL,
    "category" VARCHAR(200),
    "unit" VARCHAR(80),
    "quantity" DOUBLE PRECISION,
    "unit_price_cents" INTEGER,
    "total_abc_cents" INTEGER,
    "procurement_mode" VARCHAR(160),
    "scheduled_month" INTEGER,
    "fiscal_year" INTEGER,
    "source" JSONB NOT NULL,
    "validation" JSONB,
    CONSTRAINT "ppmp_procurement_lines_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ppmp_procurement_lines_run_id_idx" ON "ppmp_procurement_lines"("run_id");
CREATE INDEX "ppmp_procurement_lines_run_id_office_idx" ON "ppmp_procurement_lines"("run_id", "office");
CREATE INDEX "ppmp_procurement_lines_run_id_category_idx" ON "ppmp_procurement_lines"("run_id", "category");
ALTER TABLE "ppmp_procurement_lines" ADD CONSTRAINT "ppmp_procurement_lines_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "ppmp_analysis_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seed the frozen V1 defaults. These are data, not code: the BAC can edit
-- thresholds and the allowed mode list without a deploy.
INSERT INTO "ppmp_procurement_settings"
  ("version", "mode_rules")
VALUES
  (1, '{
    "allowed_modes": [
      "Competitive Bidding",
      "Limited Source Bidding",
      "Direct Contracting",
      "Repeat Order",
      "Shopping",
      "Small Value Procurement",
      "Negotiated Procurement",
      "Agency-to-Agency",
      "Direct Acquisition",
      "Lease of Vehicles"
    ],
    "synonyms": {
      "public bidding": "Competitive Bidding",
      "competitive public bidding": "Competitive Bidding",
      "svp": "Small Value Procurement",
      "small value": "Small Value Procurement",
      "shopping": "Shopping",
      "negotiated": "Negotiated Procurement",
      "direct contracting": "Direct Contracting",
      "agency to agency": "Agency-to-Agency",
      "a2a": "Agency-to-Agency",
      "repeat order": "Repeat Order",
      "direct acquisition": "Direct Acquisition"
    }
  }'::jsonb)
ON CONFLICT ("version") DO NOTHING;

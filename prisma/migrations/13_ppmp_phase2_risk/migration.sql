-- PPMP Phase 2: deterministic historical risk scoring.
--
-- Adds imported APP/PMR history, a saved risk profile on each run, and the
-- thresholds used to turn plain statistics into risk levels. No AI columns.

CREATE TABLE IF NOT EXISTS "ppmp_historical_apps" (
    "id" UUID NOT NULL,
    "fiscal_year" INTEGER NOT NULL,
    "office" VARCHAR(200) NOT NULL,
    "category" VARCHAR(200),
    "item" TEXT NOT NULL,
    "uacs_code" VARCHAR(120),
    "abc_cents" INTEGER,
    "awarded_cents" INTEGER,
    "supplier" VARCHAR(240),
    "planned_month" INTEGER,
    "award_date" DATE,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    "source" JSONB,
    CONSTRAINT "ppmp_historical_apps_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ppmp_historical_apps_fiscal_year_idx"
    ON "ppmp_historical_apps"("fiscal_year");
CREATE INDEX IF NOT EXISTS "ppmp_historical_apps_office_idx"
    ON "ppmp_historical_apps"("office");
CREATE INDEX IF NOT EXISTS "ppmp_historical_apps_category_idx"
    ON "ppmp_historical_apps"("category");

CREATE TABLE IF NOT EXISTS "ppmp_historical_pmrs" (
    "id" UUID NOT NULL,
    "app_id" UUID,
    "fiscal_year" INTEGER NOT NULL,
    "office" VARCHAR(200) NOT NULL,
    "category" VARCHAR(200),
    "item" TEXT NOT NULL,
    "uacs_code" VARCHAR(120),
    "abc_cents" INTEGER,
    "actual_cost_cents" INTEGER,
    "delivery_delay_days" INTEGER,
    "variation_orders_cents" INTEGER,
    "supplier" VARCHAR(240),
    "status" VARCHAR(40),
    "completed_at" DATE,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    "source" JSONB,
    CONSTRAINT "ppmp_historical_pmrs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ppmp_historical_pmrs_fiscal_year_idx"
    ON "ppmp_historical_pmrs"("fiscal_year");
CREATE INDEX IF NOT EXISTS "ppmp_historical_pmrs_office_idx"
    ON "ppmp_historical_pmrs"("office");
CREATE INDEX IF NOT EXISTS "ppmp_historical_pmrs_category_idx"
    ON "ppmp_historical_pmrs"("category");

-- The saved risk profile for each analysis run.
ALTER TABLE "ppmp_analysis_runs"
    ADD COLUMN IF NOT EXISTS "risk_scores" JSONB;

-- Configurable thresholds. Defaults are data, not legal conclusions.
ALTER TABLE "ppmp_procurement_settings"
    ADD COLUMN IF NOT EXISTS "risk_min_samples" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "ppmp_procurement_settings"
    ADD COLUMN IF NOT EXISTS "risk_medium_delay_days" INTEGER NOT NULL DEFAULT 14;
ALTER TABLE "ppmp_procurement_settings"
    ADD COLUMN IF NOT EXISTS "risk_high_delay_days" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "ppmp_procurement_settings"
    ADD COLUMN IF NOT EXISTS "risk_medium_cost_ratio" DOUBLE PRECISION NOT NULL DEFAULT 1.05;
ALTER TABLE "ppmp_procurement_settings"
    ADD COLUMN IF NOT EXISTS "risk_high_cost_ratio" DOUBLE PRECISION NOT NULL DEFAULT 1.1;

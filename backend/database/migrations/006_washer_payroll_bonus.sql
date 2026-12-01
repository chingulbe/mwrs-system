ALTER TABLE payroll_config
  ADD COLUMN IF NOT EXISTS washer_production_bonus_rate NUMERIC(10,2) NOT NULL DEFAULT 2
  CHECK (washer_production_bonus_rate >= 0);

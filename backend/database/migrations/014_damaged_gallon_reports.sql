ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS damage_report JSONB;

CREATE TABLE IF NOT EXISTS damage_reports (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  customer_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  customer_name VARCHAR(160) NOT NULL,
  order_code VARCHAR(32) NOT NULL,
  container_type VARCHAR(80) NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  reason VARCHAR(64) NOT NULL CHECK (reason IN (
    'Cracked / Leaking Gallon',
    'Damaged Cap / Broken Seal',
    'Contaminated / Unsanitary Container',
    'Damaged During Transit',
    'Other'
  )),
  notes TEXT NOT NULL DEFAULT '',
  reported_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reported_by VARCHAR(160) NOT NULL,
  reporter_role VARCHAR(16) NOT NULL CHECK (reporter_role IN ('Customer', 'Washer', 'Rider', 'Admin')),
  reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status VARCHAR(16) NOT NULL DEFAULT 'Reported' CHECK (status IN ('Reported', 'Resolved', 'Written Off')),
  inventory_deducted BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS damage_reports_reported_at_idx
  ON damage_reports(reported_at DESC);
CREATE INDEX IF NOT EXISTS damage_reports_order_id_idx
  ON damage_reports(order_id);

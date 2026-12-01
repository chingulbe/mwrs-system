ALTER TABLE borrowed_containers
  ADD COLUMN IF NOT EXISTS customer_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS order_id BIGINT REFERENCES orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS returned_quantity INTEGER NOT NULL DEFAULT 0
    CHECK (returned_quantity >= 0 AND returned_quantity <= quantity);

UPDATE borrowed_containers
SET returned_quantity = quantity
WHERE is_returned = TRUE AND returned_quantity = 0;

UPDATE borrowed_containers AS borrowed
SET customer_id = customer.id
FROM users AS customer
WHERE borrowed.customer_id IS NULL
  AND borrowed.customer_phone IS NOT NULL
  AND borrowed.customer_phone = customer.phone
  AND customer.role = 'customer';

CREATE INDEX IF NOT EXISTS borrowed_containers_customer_open_idx
  ON borrowed_containers(customer_id, date_borrowed DESC)
  WHERE is_returned = FALSE;

CREATE TABLE IF NOT EXISTS container_return_requests (
  id BIGSERIAL PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  method VARCHAR(40) NOT NULL CHECK (method IN ('Rider Pickup', 'Walk-in Drop-off at Station')),
  delivery_address TEXT,
  note TEXT,
  status VARCHAR(16) NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Completed', 'Cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  returned_at TIMESTAMPTZ,
  returned_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS container_return_requests_customer_status_idx
  ON container_return_requests(customer_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS container_return_requests_pending_idx
  ON container_return_requests(status, created_at DESC)
  WHERE status = 'Pending';

ALTER TABLE inventory DROP CONSTRAINT IF EXISTS inventory_item_code_check;
ALTER TABLE inventory
  ADD CONSTRAINT inventory_item_code_check
  CHECK (item_code IN ('caps', 'seals', 'covers', 'Slim', 'Round', 'Mini', 'Bottle'));
INSERT INTO inventory (item_code, item_name, quantity, min_stock, max_stock) VALUES
  ('Mini', 'Mini gallons', 30, 5, 100),
  ('Bottle', 'Refill bottles', 40, 5, 100)
ON CONFLICT (item_code) DO NOTHING;

ALTER TABLE lab_tests
  ADD COLUMN IF NOT EXISTS result VARCHAR(12)
    CHECK (result IN ('Passed', 'Failed')),
  ADD COLUMN IF NOT EXISTS lab_reference TEXT,
  ADD COLUMN IF NOT EXISTS notes TEXT;

CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  full_name VARCHAR(160) NOT NULL,
  email VARCHAR(254) NOT NULL UNIQUE,
  phone VARCHAR(32) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role VARCHAR(16) NOT NULL CHECK (role IN ('admin', 'rider', 'washer', 'customer')),
  address TEXT,
  photo_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS addresses (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label VARCHAR(40) NOT NULL CHECK (label IN ('Home', 'Office')),
  line_address TEXT NOT NULL,
  phone_number VARCHAR(32) NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX addresses_one_default_per_user ON addresses(user_id) WHERE is_default;

CREATE TABLE IF NOT EXISTS products (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  pickup_price NUMERIC(10,2) NOT NULL CHECK (pickup_price >= 0),
  delivery_price NUMERIC(10,2) NOT NULL CHECK (delivery_price >= 0),
  container_type VARCHAR(16) NOT NULL CHECK (container_type IN ('Slim', 'Round', 'Mini', 'Bottle')),
  volume_in_gallons NUMERIC(7,3) NOT NULL CHECK (volume_in_gallons > 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS orders (
  id BIGSERIAL PRIMARY KEY,
  order_code VARCHAR(32) NOT NULL UNIQUE,
  customer_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  customer_name VARCHAR(160) NOT NULL,
  order_type VARCHAR(16) NOT NULL CHECK (order_type IN ('Online', 'Walk-in', 'Pickup')),
  container_option VARCHAR(24) NOT NULL CHECK (container_option IN ('Borrow', 'Own Gallon', 'Buy New Gallon')),
  product_id BIGINT NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  delivery_address TEXT,
  total_amount NUMERIC(12,2) NOT NULL CHECK (total_amount >= 0),
  payment_status BOOLEAN NOT NULL DEFAULT FALSE,
  fulfillment_type VARCHAR(20) NOT NULL CHECK (fulfillment_type IN ('Store pickup', 'Home delivery')),
  status VARCHAR(24) NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Preparing', 'Ready', 'Out for Delivery', 'Delivered')),
  rider_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  rating SMALLINT CHECK (rating BETWEEN 1 AND 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX orders_customer_created_idx ON orders(customer_id, created_at DESC);
CREATE INDEX orders_queue_idx ON orders(status, created_at) WHERE status IN ('Pending', 'Preparing');
CREATE INDEX orders_rider_active_idx ON orders(rider_id, status) WHERE rider_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS tank_status (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  tank_capacity NUMERIC(8,2) NOT NULL DEFAULT 60 CHECK (tank_capacity > 0),
  current_level NUMERIC(8,2) NOT NULL DEFAULT 60 CHECK (current_level >= 0 AND current_level <= tank_capacity),
  total_produced_today NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (total_produced_today >= 0),
  last_refilled_at TIMESTAMPTZ,
  updated_by_washer_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO tank_status (id) VALUES (1);

CREATE TABLE IF NOT EXISTS tank_logs (
  id BIGSERIAL PRIMARY KEY,
  event_type VARCHAR(16) NOT NULL CHECK (event_type IN ('production', 'refill', 'adjustment')),
  gallons NUMERIC(10,2) NOT NULL CHECK (gallons >= 0),
  order_id BIGINT REFERENCES orders(id) ON DELETE SET NULL,
  performed_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inventory (
  id BIGSERIAL PRIMARY KEY,
  item_code VARCHAR(24) NOT NULL UNIQUE CHECK (item_code IN ('caps', 'seals', 'covers', 'Slim', 'Round')),
  item_name VARCHAR(100) NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  min_stock INTEGER NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  max_stock INTEGER NOT NULL DEFAULT 0 CHECK (max_stock >= min_stock),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO inventory (item_code, item_name, quantity, min_stock, max_stock) VALUES
  ('caps', 'Bottle caps', 200, 10, 500), ('seals', 'Safety seals', 200, 10, 500),
  ('covers', 'Gallon covers', 150, 5, 250), ('Slim', 'Slim gallons', 50, 5, 100),
  ('Round', 'Round gallons', 50, 5, 100);

CREATE TABLE IF NOT EXISTS borrowed_containers (
  id BIGSERIAL PRIMARY KEY,
  customer_name VARCHAR(160) NOT NULL,
  customer_phone VARCHAR(32),
  container_size VARCHAR(16) NOT NULL CHECK (container_size IN ('Slim', 'Round', 'Mini', 'Bottle')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  date_borrowed TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_returned BOOLEAN NOT NULL DEFAULT FALSE,
  date_returned TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS expenses (
  id BIGSERIAL PRIMARY KEY,
  category VARCHAR(24) NOT NULL CHECK (category IN ('Maintenance', 'Filters', 'Utilities', 'Lab tests', 'Supplies', 'Other')),
  description TEXT NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  date_incurred DATE NOT NULL DEFAULT CURRENT_DATE,
  logged_by_admin_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payroll_config (
  id BIGSERIAL PRIMARY KEY,
  staff_id BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  daily_wage NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (daily_wage >= 0),
  delivery_commission_rate NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (delivery_commission_rate >= 0),
  days_worked INTEGER NOT NULL DEFAULT 0 CHECK (days_worked >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lab_tests (
  id BIGSERIAL PRIMARY KEY,
  test_date DATE NOT NULL,
  next_due_date DATE,
  cost NUMERIC(12,2) NOT NULL CHECK (cost >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'Scheduled' CHECK (status IN ('Scheduled', 'Completed', 'Overdue')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS password_reset_codes (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  verified_at TIMESTAMPTZ,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX password_reset_user_created_idx ON password_reset_codes(user_id, created_at DESC);

INSERT INTO products (name, pickup_price, delivery_price, container_type, volume_in_gallons) VALUES
  ('Big Slim Gallon', 30, 35, 'Slim', 5),
  ('Round Gallon', 30, 35, 'Round', 5),
  ('Mini Slim Gallon', 15, 18, 'Mini', 3),
  ('7 Liters Bottle', 12, 15, 'Bottle', 1.85),
  ('8-10 Liters Bottle', 14, 17, 'Bottle', 2.38);
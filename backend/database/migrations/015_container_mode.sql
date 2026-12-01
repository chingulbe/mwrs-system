ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS container_mode VARCHAR(12),
  ADD COLUMN IF NOT EXISTS container_stock_deducted BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE orders
SET container_mode = CASE
  WHEN LOWER(container_option) LIKE '%borrow%' THEN 'borrow'
  ELSE 'own'
END
WHERE container_mode IS NULL;

UPDATE orders
SET container_stock_deducted = TRUE
WHERE container_mode = 'borrow' AND inventory_deducted = TRUE;

ALTER TABLE orders
  ALTER COLUMN container_mode SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_container_mode_check' AND conrelid = 'orders'::regclass
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT orders_container_mode_check
      CHECK (container_mode IN ('own', 'borrow'));
  END IF;
END;
$$;

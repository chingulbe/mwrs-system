ALTER TABLE borrowed_containers
  ADD COLUMN IF NOT EXISTS source VARCHAR(24) NOT NULL DEFAULT 'Walk-in'
    CHECK (source IN ('Online Order', 'Walk-in'));

UPDATE borrowed_containers AS borrowed
SET source = CASE
  WHEN EXISTS (
    SELECT 1 FROM orders
    WHERE orders.id = borrowed.order_id AND orders.order_type = 'Online'
  ) THEN 'Online Order'
  ELSE 'Walk-in'
END;

INSERT INTO borrowed_containers
  (customer_id, order_id, customer_name, customer_phone, container_size, quantity, date_borrowed, source)
SELECT order.customer_id, order.id, order.customer_name, customer.phone, product.container_type,
       order.quantity, order.created_at, 'Online Order'
FROM orders AS order
JOIN products AS product ON product.id = order.product_id
LEFT JOIN users AS customer ON customer.id = order.customer_id
WHERE order.order_type = 'Online'
  AND order.container_option = 'Borrow'
  AND order.customer_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM borrowed_containers AS borrowed WHERE borrowed.order_id = order.id
  );

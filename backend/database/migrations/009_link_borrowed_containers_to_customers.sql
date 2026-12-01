UPDATE borrowed_containers AS borrowed
SET customer_id = (
  SELECT customer.id
  FROM users AS customer
  WHERE customer.role = 'customer'
    AND regexp_replace(regexp_replace(customer.phone, '[^0-9]', '', 'g'), '^63', '0')
      = regexp_replace(regexp_replace(borrowed.customer_phone, '[^0-9]', '', 'g'), '^63', '0')
  ORDER BY customer.id
  LIMIT 1
)
WHERE borrowed.customer_id IS NULL
  AND borrowed.customer_phone IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM users AS customer
    WHERE customer.role = 'customer'
      AND regexp_replace(regexp_replace(customer.phone, '[^0-9]', '', 'g'), '^63', '0')
        = regexp_replace(regexp_replace(borrowed.customer_phone, '[^0-9]', '', 'g'), '^63', '0')
  );

UPDATE inventory
SET min_stock = 20
WHERE item_code IN ('Slim', 'Round') AND min_stock < 20;
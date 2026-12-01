UPDATE inventory AS stock
SET quantity = CASE stock.item_code
  WHEN 'caps' THEN 200
  WHEN 'seals' THEN 200
  WHEN 'covers' THEN 150
  WHEN 'Slim' THEN 50
  WHEN 'Round' THEN 50
  WHEN 'Mini' THEN 30
  WHEN 'Bottle' THEN 40
END
WHERE stock.item_code IN ('caps', 'seals', 'covers', 'Slim', 'Round', 'Mini', 'Bottle')
  AND NOT EXISTS (SELECT 1 FROM inventory AS existing WHERE existing.quantity > 0);

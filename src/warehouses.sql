BEGIN;
CREATE TABLE IF NOT EXISTS warehouses (
 id SERIAL PRIMARY KEY,
 code TEXT NOT NULL UNIQUE,
 name TEXT NOT NULL,
 address TEXT NOT NULL DEFAULT '',
 is_active BOOLEAN NOT NULL DEFAULT true,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE racks ADD COLUMN IF NOT EXISTS warehouse_id INT REFERENCES warehouses(id);
ALTER TABLE racks ADD COLUMN IF NOT EXISTS is_general BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouse_general ON racks(warehouse_id) WHERE is_general;
ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS warehouse_id INT REFERENCES warehouses(id);
-- Existing totals are preserved. Previously unlocated units get a real unassigned location.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM business_settings WHERE key='_warehouse_locations_v1') THEN
  LOCK TABLE products,stock_locations IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS(SELECT 1 FROM products p WHERE p.current_stock < COALESCE((SELECT sum(qty) FROM stock_locations WHERE product_id=p.id),0)-0.001) THEN
   RAISE EXCEPTION 'Location quantities exceed product totals. Reconcile inventory before enabling godowns.';
  END IF;
  INSERT INTO stock_locations(product_id,qty)
   SELECT p.id,p.current_stock-COALESCE((SELECT sum(qty) FROM stock_locations WHERE product_id=p.id),0)
   FROM products p WHERE p.current_stock>COALESCE((SELECT sum(qty) FROM stock_locations WHERE product_id=p.id),0)
   ON CONFLICT(product_id,(COALESCE(rack_id,0)),(COALESCE(shelf_id,0))) DO UPDATE SET qty=stock_locations.qty+EXCLUDED.qty,updated_at=now();
  INSERT INTO business_settings(key,value) VALUES('_warehouse_locations_v1','complete');
 END IF;
END $$;
COMMIT;

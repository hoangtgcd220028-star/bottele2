BEGIN;
CREATE TABLE order_code_reservations (code text PRIMARY KEY);
CREATE FUNCTION next_store_order_code() RETURNS text LANGUAGE plpgsql VOLATILE AS $$
DECLARE candidate text;
BEGIN
  LOOP
    candidate := 'MĐ' || lpad(floor(random() * 1000000000)::bigint::text, 9, '0');
    INSERT INTO order_code_reservations VALUES (candidate) ON CONFLICT DO NOTHING;
    IF FOUND THEN RETURN candidate; END IF;
  END LOOP;
END;
$$;
ALTER TABLE orders ADD COLUMN "publicCode" text NOT NULL DEFAULT next_store_order_code();
CREATE UNIQUE INDEX "orders_publicCode_key" ON orders ("publicCode");
COMMIT;

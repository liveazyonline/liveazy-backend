-- A short reference for each bill, made when the bill is raised. Residents paste it in the UPI
-- payment note, so the office can match a bank entry to the bill. 8 letters and digits without the
-- look-alikes (0/O, 1/I/L), so it can be read off a bank statement and typed back.
CREATE FUNCTION new_bill_ref() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + floor(random() * 31)::int, 1), '')
  FROM generate_series(1, 8)
$$;
ALTER TABLE bills ADD COLUMN ref text NOT NULL DEFAULT new_bill_ref() CHECK (ref ~ '^[A-Z2-9]{8}$');
CREATE UNIQUE INDEX bills_ref_idx ON bills (ref);

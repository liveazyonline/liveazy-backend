-- Shared building blocks for every table.

-- Phone numbers are stored in E.164 (+919512888760), validated by the database itself.
CREATE DOMAIN e164 AS text
  CHECK (VALUE ~ '^\+[1-9][0-9]{7,14}$');

-- Keeps updated_at current: `CREATE TRIGGER … BEFORE UPDATE … EXECUTE FUNCTION set_updated_at()`.
CREATE FUNCTION set_updated_at() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

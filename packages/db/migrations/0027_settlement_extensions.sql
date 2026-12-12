-- Settlement extensions:
-- 1. Optional service period on expense_line (enabling accrual / service-period settlement)
-- 2. Correction settlements (corrects_settlement_id, superseded_at, delta_balance_cents)

ALTER TABLE expense_line ADD COLUMN service_period daterange
  CHECK (service_period IS NULL OR (NOT isempty(service_period) AND lower(service_period) IS NOT NULL AND upper(service_period) IS NOT NULL));

ALTER TABLE settlement ADD COLUMN corrects_settlement_id uuid;
ALTER TABLE settlement ADD COLUMN superseded_at timestamptz;
ALTER TABLE settlement ADD FOREIGN KEY (tenant_id, corrects_settlement_id) REFERENCES settlement (tenant_id, id);
CREATE UNIQUE INDEX settlement_corrects_idx ON settlement (corrects_settlement_id) WHERE corrects_settlement_id IS NOT NULL;

ALTER TABLE settlement DROP CONSTRAINT settlement_property_period_excl;
ALTER TABLE settlement ADD CONSTRAINT settlement_property_period_excl
  EXCLUDE USING gist (property_id WITH =, period WITH &&) WHERE (cancelled_at IS NULL AND superseded_at IS NULL);

CREATE FUNCTION settlement_check_supersede() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'settlement % is cancelled and cannot be corrected', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION 'settlement % is already superseded', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER settlement_supersede BEFORE UPDATE OF superseded_at ON settlement
  FOR EACH ROW EXECUTE FUNCTION settlement_check_supersede();

GRANT UPDATE (superseded_at) ON settlement TO hv_app;

-- For correction settlements, delta_balance_cents records corrected - previous balance;
-- a new settlement_balance charge is created iff the effective balance (>0) is positive.
ALTER TABLE settlement_statement ADD COLUMN delta_balance_cents bigint;
ALTER TABLE settlement_statement DROP CONSTRAINT settlement_statement_check;
ALTER TABLE settlement_statement ADD CONSTRAINT settlement_statement_charge_check
  CHECK ((charge_id IS NOT NULL) = (coalesce(delta_balance_cents, balance_cents) > 0));

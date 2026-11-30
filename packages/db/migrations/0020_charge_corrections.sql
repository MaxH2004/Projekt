-- Charges follow later changes of the rent data (rent change, end of the
-- tenancy, proration): their amount is corrected, and money that a lowered
-- charge no longer needs goes back to the tenant's credit. See
-- docs/domain-rules/rent-and-payments.md.

-- Set when the correction, not the user, cancelled a charge: such a charge is
-- brought back if the rent data owes it again (e.g. a tenancy end moved later).
ALTER TABLE rent_charge ADD COLUMN cancelled_by_correction boolean NOT NULL DEFAULT false;
GRANT UPDATE (amount_cents, cancelled_by_correction) ON rent_charge TO hv_app;

-- Releasing money from a charge is a negative allocation with its own journal
-- entry (from income back to tenant credit).
ALTER TABLE payment_allocation DROP CONSTRAINT payment_allocation_amount_cents_check;
ALTER TABLE payment_allocation ADD CONSTRAINT payment_allocation_amount_cents_check
  CHECK (amount_cents <> 0 AND (amount_cents > 0 OR journal_entry_id IS NOT NULL));

-- Checked at commit for every allocation and every changed charge: what
-- payments in force put on a charge lies between zero and its amount (zero
-- for a cancelled charge), and no payment gives more than its amount.
CREATE OR REPLACE FUNCTION rent_charge_check_covered(p_charge uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  covered bigint;
  owed bigint;
  charge rent_charge%ROWTYPE;
BEGIN
  SELECT * INTO charge FROM rent_charge WHERE id = p_charge;
  SELECT coalesce(sum(a.amount_cents), 0) INTO covered
  FROM payment_allocation a JOIN payment p ON p.id = a.payment_id
  WHERE a.charge_id = p_charge AND p.reversal_entry_id IS NULL;
  IF covered < 0 THEN
    RAISE EXCEPTION 'charge % is covered below zero', p_charge USING ERRCODE = 'check_violation';
  END IF;
  -- PL/pgSQL ends an IF condition at the first THEN, so no CASE inside it.
  owed := CASE WHEN charge.cancelled_at IS NULL THEN charge.amount_cents ELSE 0 END;
  IF covered > owed THEN
    RAISE EXCEPTION 'charge % is covered beyond its amount', p_charge USING ERRCODE = 'check_violation';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION payment_allocation_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT sum(a.amount_cents) FROM payment_allocation a WHERE a.payment_id = NEW.payment_id)
     > (SELECT p.amount_cents FROM payment p WHERE p.id = NEW.payment_id) THEN
    RAISE EXCEPTION 'payment % is allocated beyond its amount', NEW.payment_id USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT sum(a.amount_cents) FROM payment_allocation a WHERE a.payment_id = NEW.payment_id AND a.charge_id = NEW.charge_id) < 0 THEN
    RAISE EXCEPTION 'payment % releases more from charge % than it put on it', NEW.payment_id, NEW.charge_id USING ERRCODE = 'check_violation';
  END IF;
  PERFORM rent_charge_check_covered(NEW.charge_id);
  RETURN NULL;
END $$;

CREATE FUNCTION rent_charge_check_amount() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM rent_charge_check_covered(NEW.id);
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER rent_charge_within_covered AFTER UPDATE OF amount_cents, cancelled_at ON rent_charge
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION rent_charge_check_amount();

-- Cancelling: not twice, and not while payments in force still cover the
-- charge (net of releases). Only a correction may bring a charge it cancelled back.
CREATE OR REPLACE FUNCTION rent_charge_check_cancel() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cancelled_at IS NULL THEN
    IF OLD.cancelled_at IS NOT NULL AND NOT OLD.cancelled_by_correction THEN
      RAISE EXCEPTION 'charge % was cancelled by the user', OLD.id USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'charge % is already cancelled', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  IF (
    SELECT coalesce(sum(a.amount_cents), 0) FROM payment_allocation a JOIN payment p ON p.id = a.payment_id
    WHERE a.charge_id = OLD.id AND p.reversal_entry_id IS NULL
  ) > 0 THEN
    RAISE EXCEPTION 'charge % has payments allocated', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

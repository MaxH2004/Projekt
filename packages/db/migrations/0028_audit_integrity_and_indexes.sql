-- Audit integrity fixes and performance indexes:
-- 1. Allow multiple settlement_balance charges in the same month (corrections,
--    cancel+re-settle, catch-up settlements) while keeping recurring monthly
--    charges unique per (tenancy_id, period_month, kind).
-- 2. Prevent cancelling superseded or correction settlements and forbid invalid
--    settlement state combinations.
-- 3. Enforce cross-table booking exclusivity on bank_transaction under FOR UPDATE
--    row lock across payment, expense, credit_refund and bank_booking.
-- 4. Add missing indexes for frequent tenant/foreign-key queries.

ALTER TABLE rent_charge DROP CONSTRAINT rent_charge_tenancy_id_period_month_kind_key;
CREATE UNIQUE INDEX rent_charge_recurring_unique_idx
  ON rent_charge (tenancy_id, period_month, kind)
  WHERE kind <> 'settlement_balance';

ALTER TABLE settlement ADD CONSTRAINT settlement_not_both_cancelled_and_superseded
  CHECK (NOT (cancelled_at IS NOT NULL AND superseded_at IS NOT NULL));
ALTER TABLE settlement ADD CONSTRAINT settlement_not_self_correction
  CHECK (corrects_settlement_id IS NULL OR corrects_settlement_id <> id);

CREATE OR REPLACE FUNCTION settlement_check_cancel() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'settlement % is already cancelled', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION 'settlement % is superseded and cannot be cancelled', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.corrects_settlement_id IS NOT NULL THEN
    RAISE EXCEPTION 'correction settlement % cannot be cancelled', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  IF EXISTS (SELECT FROM credit_refund r WHERE r.settlement_id = OLD.id AND r.reversal_entry_id IS NULL) THEN
    RAISE EXCEPTION 'settlement % has a credit paid out', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION bank_transaction_check_exclusive() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.bank_transaction_id IS NOT NULL THEN
    PERFORM 1 FROM bank_transaction WHERE id = NEW.bank_transaction_id FOR UPDATE;
    IF EXISTS (SELECT FROM bank_transaction t WHERE t.id = NEW.bank_transaction_id AND t.ignored_at IS NOT NULL) THEN
      RAISE EXCEPTION 'bank transaction % is ignored', NEW.bank_transaction_id USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT FROM payment p WHERE p.bank_transaction_id = NEW.bank_transaction_id AND p.reversal_entry_id IS NULL)
       OR EXISTS (SELECT FROM expense e WHERE e.bank_transaction_id = NEW.bank_transaction_id AND e.reversal_entry_id IS NULL)
       OR EXISTS (SELECT FROM credit_refund r WHERE r.bank_transaction_id = NEW.bank_transaction_id AND r.reversal_entry_id IS NULL)
       OR EXISTS (SELECT FROM bank_booking b WHERE b.bank_transaction_id = NEW.bank_transaction_id AND b.reversal_entry_id IS NULL) THEN
      RAISE EXCEPTION 'bank transaction % is already booked', NEW.bank_transaction_id USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER payment_bank_exclusive BEFORE INSERT ON payment
  FOR EACH ROW EXECUTE FUNCTION bank_transaction_check_exclusive();
CREATE TRIGGER expense_bank_exclusive BEFORE INSERT ON expense
  FOR EACH ROW EXECUTE FUNCTION bank_transaction_check_exclusive();
CREATE TRIGGER credit_refund_bank_exclusive BEFORE INSERT ON credit_refund
  FOR EACH ROW EXECUTE FUNCTION bank_transaction_check_exclusive();
CREATE TRIGGER bank_booking_exclusive BEFORE INSERT ON bank_booking
  FOR EACH ROW EXECUTE FUNCTION bank_transaction_check_exclusive();

-- Performance indexes for hot tenant/FK query paths.
CREATE INDEX building_property_idx ON building (property_id);
CREATE INDEX meter_unit_idx ON meter (unit_id) WHERE unit_id IS NOT NULL;
CREATE INDEX meter_building_idx ON meter (building_id) WHERE building_id IS NOT NULL;
CREATE INDEX tenancy_party_person_idx ON tenancy_party (person_id);
CREATE INDEX journal_entry_tenant_date_idx ON journal_entry (tenant_id, booking_date);
CREATE INDEX expense_tenant_paid_on_idx ON expense (tenant_id, paid_on) WHERE reversal_entry_id IS NULL;
CREATE INDEX expense_line_service_period_idx ON expense_line USING gist (property_id, service_period) WHERE service_period IS NOT NULL;
CREATE INDEX payment_tenant_received_on_idx ON payment (tenant_id, received_on);
CREATE INDEX payment_tenancy_idx ON payment (tenancy_id);
CREATE INDEX rent_charge_tenant_month_idx ON rent_charge (tenant_id, period_month);
CREATE INDEX settlement_property_period_idx ON settlement (property_id, lower(period) DESC);

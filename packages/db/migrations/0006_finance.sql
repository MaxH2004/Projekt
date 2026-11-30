-- Rent charges, bank accounts and statements, assigning bank transactions and
-- allocating payments to charges. See docs/adr/0003-rent-charges-and-payments.md.

-- What a unit is let as; decides the income account for base rent.
ALTER TABLE unit ADD COLUMN usage text NOT NULL DEFAULT 'apartment' CHECK (usage IN ('apartment', 'garage', 'other'));

-- How a partly covered month is charged; set by the rental contract.
ALTER TABLE tenancy ADD COLUMN proration text NOT NULL DEFAULT 'calendar_days' CHECK (proration IN ('calendar_days', 'thirty_days'));

-- What a tenancy owes for one calendar month and one rent component. Several
-- rows for the same month and component add up: later rows are corrections
-- (negative when less is owed). Not a journal entry: the ledger records cash only.
CREATE TABLE rent_charge (
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES organization (id),
  tenancy_id   uuid NOT NULL,
  -- First day of the month.
  month        date NOT NULL CHECK (extract(day FROM month) = 1),
  kind         text NOT NULL CHECK (kind IN ('base_rent', 'operating_cost_advance', 'heating_cost_advance')),
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, tenancy_id) REFERENCES tenancy (tenant_id, id)
);
CREATE INDEX rent_charge_item_idx ON rent_charge (tenancy_id, month, kind);

CREATE TABLE bank_account (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES organization (id),
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  -- Upper case without spaces; the checksum is validated by the application.
  iban        text NOT NULL CHECK (iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, iban)
);

-- Every statement file as it was uploaded, once per account.
CREATE TABLE bank_statement_file (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES organization (id),
  bank_account_id uuid NOT NULL,
  format          text NOT NULL CHECK (format IN ('camt053')),
  sha256          text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content         text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (bank_account_id, sha256),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES bank_account (tenant_id, id)
);

-- Imported bank transactions. Immutable; what happened to them is recorded in transaction_assignment.
CREATE TABLE bank_transaction (
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES organization (id),
  bank_account_id   uuid NOT NULL,
  statement_file_id uuid NOT NULL,
  -- The bank's reference, or a key built from the transaction's fields.
  import_key        text NOT NULL CHECK (length(import_key) > 0),
  booking_date      date NOT NULL,
  value_date        date,
  -- Positive = incoming, negative = outgoing.
  amount_cents      bigint NOT NULL CHECK (amount_cents <> 0),
  counterparty_name text,
  counterparty_iban text,
  remittance_info   text NOT NULL DEFAULT '',
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (bank_account_id, import_key),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES bank_account (tenant_id, id),
  FOREIGN KEY (tenant_id, statement_file_id) REFERENCES bank_statement_file (tenant_id, id)
);
CREATE INDEX bank_transaction_account_idx ON bank_transaction (bank_account_id, booking_date);
CREATE INDEX bank_transaction_counterparty_idx ON bank_transaction (counterparty_iban);

-- A bank transaction assigned to a tenancy (a rent payment) or posted to an
-- account. Undoing it sets the reversal; the transaction can then be assigned anew.
CREATE TABLE transaction_assignment (
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES organization (id),
  bank_transaction_id uuid NOT NULL,
  tenancy_id          uuid,
  account_id          uuid,
  -- Cost centre of the posting.
  property_id         uuid,
  journal_entry_id    uuid NOT NULL,
  reversal_entry_id   uuid,
  reversed_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, bank_transaction_id) REFERENCES bank_transaction (tenant_id, id),
  FOREIGN KEY (tenant_id, tenancy_id) REFERENCES tenancy (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account (tenant_id, id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property (tenant_id, id),
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES journal_entry (tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_entry_id) REFERENCES journal_entry (tenant_id, id),
  CHECK ((tenancy_id IS NULL) <> (account_id IS NULL)),
  CHECK ((reversal_entry_id IS NULL) = (reversed_at IS NULL))
);
-- At most one active assignment per transaction.
CREATE UNIQUE INDEX transaction_assignment_active_idx ON transaction_assignment (bank_transaction_id) WHERE reversed_at IS NULL;
CREATE INDEX transaction_assignment_tenancy_idx ON transaction_assignment (tenancy_id) WHERE tenancy_id IS NOT NULL;

-- The only change allowed is undoing an active assignment, once.
CREATE FUNCTION transaction_assignment_check_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.reversed_at IS NOT NULL OR NEW.reversed_at IS NULL
     OR (NEW.id, NEW.tenant_id, NEW.bank_transaction_id, NEW.tenancy_id, NEW.account_id, NEW.property_id, NEW.journal_entry_id, NEW.created_at)
        IS DISTINCT FROM
        (OLD.id, OLD.tenant_id, OLD.bank_transaction_id, OLD.tenancy_id, OLD.account_id, OLD.property_id, OLD.journal_entry_id, OLD.created_at) THEN
    RAISE EXCEPTION 'transaction assignment % can only be undone once', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER transaction_assignment_guard BEFORE UPDATE OR DELETE ON transaction_assignment
  FOR EACH ROW EXECUTE FUNCTION transaction_assignment_check_change();

-- Part of a rent payment that settles part of an open item (tenancy, month,
-- component). Negative rows release money again, e.g. after a correction or
-- when an assignment is undone. Insert-only.
CREATE TABLE payment_allocation (
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES organization (id),
  assignment_id    uuid NOT NULL,
  tenancy_id       uuid NOT NULL,
  month            date NOT NULL CHECK (extract(day FROM month) = 1),
  kind             text NOT NULL CHECK (kind IN ('base_rent', 'operating_cost_advance', 'heating_cost_advance')),
  amount_cents     bigint NOT NULL CHECK (amount_cents <> 0),
  -- The entry that posted this movement.
  journal_entry_id uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id, assignment_id) REFERENCES transaction_assignment (tenant_id, id),
  FOREIGN KEY (tenant_id, tenancy_id) REFERENCES tenancy (tenant_id, id),
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES journal_entry (tenant_id, id)
);
CREATE INDEX payment_allocation_item_idx ON payment_allocation (tenancy_id, month, kind);
CREATE INDEX payment_allocation_assignment_idx ON payment_allocation (assignment_id);

CREATE TRIGGER payment_allocation_immutable BEFORE UPDATE OR DELETE ON payment_allocation
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();
CREATE TRIGGER payment_allocation_no_truncate BEFORE TRUNCATE ON payment_allocation
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change();
CREATE TRIGGER rent_charge_immutable BEFORE UPDATE OR DELETE ON rent_charge
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();
CREATE TRIGGER rent_charge_no_truncate BEFORE TRUNCATE ON rent_charge
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change();
CREATE TRIGGER bank_transaction_immutable BEFORE UPDATE OR DELETE ON bank_transaction
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();

-- Checked at commit for every open item and assignment that changed:
-- an item is never owed less than zero nor paid more than owed; an assignment
-- never allocates less than zero or more than its transaction, and an undone
-- one allocates nothing; allocations belong to the assignment's tenancy.
CREATE FUNCTION finance_check_totals(p_tenancy uuid, p_month date, p_kind text, p_assignment uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  owed bigint;
  paid bigint;
  allocated bigint;
  tx_amount bigint;
  assignment transaction_assignment%ROWTYPE;
BEGIN
  IF p_tenancy IS NOT NULL THEN
    SELECT coalesce(sum(amount_cents), 0) INTO owed FROM rent_charge WHERE tenancy_id = p_tenancy AND month = p_month AND kind = p_kind;
    SELECT coalesce(sum(amount_cents), 0) INTO paid FROM payment_allocation WHERE tenancy_id = p_tenancy AND month = p_month AND kind = p_kind;
    IF owed < 0 THEN
      RAISE EXCEPTION 'rent of tenancy % for % % is below zero', p_tenancy, p_month, p_kind USING ERRCODE = 'check_violation';
    END IF;
    IF paid < 0 OR paid > owed THEN
      RAISE EXCEPTION 'rent of tenancy % for % % is paid % of %', p_tenancy, p_month, p_kind, paid, owed USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF p_assignment IS NOT NULL THEN
    SELECT * INTO assignment FROM transaction_assignment WHERE id = p_assignment;
    SELECT amount_cents INTO tx_amount FROM bank_transaction WHERE id = assignment.bank_transaction_id;
    SELECT coalesce(sum(amount_cents), 0) INTO allocated FROM payment_allocation WHERE assignment_id = p_assignment;
    IF allocated < 0 OR allocated > greatest(tx_amount, 0) OR (assignment.reversed_at IS NOT NULL AND allocated <> 0) THEN
      RAISE EXCEPTION 'assignment % allocates % of %', p_assignment, allocated, tx_amount USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT FROM payment_allocation WHERE assignment_id = p_assignment AND tenancy_id IS DISTINCT FROM assignment.tenancy_id) THEN
      RAISE EXCEPTION 'assignment % allocates to another tenancy', p_assignment USING ERRCODE = 'check_violation';
    END IF;
  END IF;
END $$;

CREATE FUNCTION rent_charge_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM finance_check_totals(NEW.tenancy_id, NEW.month, NEW.kind, NULL);
  RETURN NULL;
END $$;
CREATE FUNCTION payment_allocation_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM finance_check_totals(NEW.tenancy_id, NEW.month, NEW.kind, NEW.assignment_id);
  RETURN NULL;
END $$;
CREATE FUNCTION transaction_assignment_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenancy_id IS NOT NULL AND (SELECT amount_cents FROM bank_transaction WHERE id = NEW.bank_transaction_id) <= 0 THEN
    RAISE EXCEPTION 'only incoming transactions can be assigned to a tenancy' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM finance_check_totals(NULL, NULL, NULL, NEW.id);
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER rent_charge_totals AFTER INSERT ON rent_charge
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rent_charge_check();
CREATE CONSTRAINT TRIGGER payment_allocation_totals AFTER INSERT ON payment_allocation
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_allocation_check();
CREATE CONSTRAINT TRIGGER transaction_assignment_totals AFTER INSERT OR UPDATE ON transaction_assignment
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION transaction_assignment_check();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['rent_charge', 'bank_account', 'bank_statement_file', 'bank_transaction', 'transaction_assignment', 'payment_allocation'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
      t
    );
  END LOOP;
END $$;

GRANT SELECT, INSERT ON rent_charge, payment_allocation, bank_statement_file, bank_transaction TO hv_app;
GRANT SELECT, INSERT, UPDATE ON bank_account, transaction_assignment TO hv_app;

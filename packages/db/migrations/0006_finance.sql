-- Rent charges (open items), bank accounts, imported bank transactions and
-- the allocation of payments to charges. See docs/adr/0003-rent-charges-and-payments.md.

-- What a tenancy owes for one calendar month and one rent component.
-- Not a journal entry: the ledger records cash only.
CREATE TABLE rent_charge (
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES organization (id),
  tenancy_id   uuid NOT NULL,
  -- First day of the month.
  month        date NOT NULL CHECK (extract(day FROM month) = 1),
  kind         text NOT NULL CHECK (kind IN ('base_rent', 'operating_cost_advance', 'heating_cost_advance')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenancy_id, month, kind),
  FOREIGN KEY (tenant_id, tenancy_id) REFERENCES tenancy (tenant_id, id)
);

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

CREATE TABLE bank_transaction (
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES organization (id),
  bank_account_id   uuid NOT NULL,
  -- The bank's reference, or a hash of the transaction's fields.
  import_key        text NOT NULL CHECK (length(import_key) > 0),
  booking_date      date NOT NULL,
  value_date        date,
  -- Positive = incoming, negative = outgoing.
  amount_cents      bigint NOT NULL CHECK (amount_cents <> 0),
  counterparty_name text,
  counterparty_iban text,
  remittance_info   text NOT NULL DEFAULT '',
  -- Set together when the transaction is assigned to a tenancy and posted.
  tenancy_id        uuid,
  journal_entry_id  uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (bank_account_id, import_key),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES bank_account (tenant_id, id),
  FOREIGN KEY (tenant_id, tenancy_id) REFERENCES tenancy (tenant_id, id),
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES journal_entry (tenant_id, id),
  CHECK ((tenancy_id IS NULL) = (journal_entry_id IS NULL)),
  CHECK (tenancy_id IS NULL OR amount_cents > 0)
);
CREATE INDEX bank_transaction_account_idx ON bank_transaction (bank_account_id, booking_date);
CREATE INDEX bank_transaction_counterparty_idx ON bank_transaction (counterparty_iban) WHERE tenancy_id IS NOT NULL;

-- A posted transaction is frozen: only the step from unassigned to assigned is allowed.
CREATE FUNCTION bank_transaction_check_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'bank transaction % is posted', OLD.id USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.journal_entry_id IS NOT NULL
     OR (NEW.tenant_id, NEW.bank_account_id, NEW.import_key, NEW.booking_date, NEW.value_date, NEW.amount_cents,
         NEW.counterparty_name, NEW.counterparty_iban, NEW.remittance_info)
        IS DISTINCT FROM
        (OLD.tenant_id, OLD.bank_account_id, OLD.import_key, OLD.booking_date, OLD.value_date, OLD.amount_cents,
         OLD.counterparty_name, OLD.counterparty_iban, OLD.remittance_info) THEN
    RAISE EXCEPTION 'bank transaction % cannot be changed', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER bank_transaction_frozen BEFORE UPDATE OR DELETE ON bank_transaction
  FOR EACH ROW EXECUTE FUNCTION bank_transaction_check_change();

-- Part of a bank transaction that settles part of a charge. Insert-only.
CREATE TABLE payment_allocation (
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES organization (id),
  bank_transaction_id uuid NOT NULL,
  rent_charge_id      uuid NOT NULL,
  amount_cents        bigint NOT NULL CHECK (amount_cents > 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (bank_transaction_id, rent_charge_id),
  FOREIGN KEY (tenant_id, bank_transaction_id) REFERENCES bank_transaction (tenant_id, id),
  FOREIGN KEY (tenant_id, rent_charge_id) REFERENCES rent_charge (tenant_id, id)
);
CREATE INDEX payment_allocation_charge_idx ON payment_allocation (rent_charge_id);

CREATE TRIGGER payment_allocation_immutable BEFORE UPDATE OR DELETE ON payment_allocation
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();
CREATE TRIGGER payment_allocation_no_truncate BEFORE TRUNCATE ON payment_allocation
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change();
CREATE TRIGGER rent_charge_immutable BEFORE UPDATE OR DELETE ON rent_charge
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();

-- Checked at commit: no charge is paid more than its amount, no transaction
-- is allocated more than its amount.
CREATE FUNCTION payment_allocation_check_totals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT sum(a.amount_cents) FROM payment_allocation a WHERE a.rent_charge_id = NEW.rent_charge_id)
     > (SELECT c.amount_cents FROM rent_charge c WHERE c.id = NEW.rent_charge_id) THEN
    RAISE EXCEPTION 'charge % is paid more than its amount', NEW.rent_charge_id USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT sum(a.amount_cents) FROM payment_allocation a WHERE a.bank_transaction_id = NEW.bank_transaction_id)
     > (SELECT t.amount_cents FROM bank_transaction t WHERE t.id = NEW.bank_transaction_id) THEN
    RAISE EXCEPTION 'transaction % is allocated more than its amount', NEW.bank_transaction_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER payment_allocation_totals AFTER INSERT ON payment_allocation
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payment_allocation_check_totals();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['rent_charge', 'bank_account', 'bank_transaction', 'payment_allocation'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
      t
    );
  END LOOP;
END $$;

GRANT SELECT, INSERT ON rent_charge, payment_allocation TO hv_app;
GRANT SELECT, INSERT, UPDATE ON bank_account TO hv_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON bank_transaction TO hv_app;

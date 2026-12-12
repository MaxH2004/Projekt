-- Master data extensions:
-- 1. Owner entity linked optionally from property
-- 2. Rooms (in tenths) and co-ownership share fraction on unit
-- 3. Meter replacement chain (replaced_meter_id, replaced_on)
-- 4. Indexed rent baseline (VPI + base date) on tenancy
-- 5. Deposit interest credits per tenancy (booked to 355000, T5/L7)

CREATE TABLE owner (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES organization (id),
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  street      text CHECK (street IS NULL OR length(trim(street)) > 0),
  postal_code text CHECK (postal_code IS NULL OR length(trim(postal_code)) > 0),
  city        text CHECK (city IS NULL OR length(trim(city)) > 0),
  tax_id      text CHECK (tax_id IS NULL OR length(trim(tax_id)) > 0),
  email       text CHECK (email IS NULL OR length(trim(email)) > 0),
  phone       text CHECK (phone IS NULL OR length(trim(phone)) > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);

ALTER TABLE owner ENABLE ROW LEVEL SECURITY;
ALTER TABLE owner FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON owner
  USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY backup_read ON owner FOR SELECT TO hv_dump USING (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON owner TO hv_app;
GRANT SELECT ON owner TO hv_dump;

ALTER TABLE property ADD COLUMN owner_id uuid;
ALTER TABLE property ADD FOREIGN KEY (tenant_id, owner_id) REFERENCES owner (tenant_id, id) ON DELETE RESTRICT;
CREATE INDEX property_owner_idx ON property (owner_id) WHERE owner_id IS NOT NULL;

-- Unit rooms in tenths (e.g. 2.5 rooms = 25) and optional co-ownership share (e.g. 125 / 1000).
ALTER TABLE unit ADD COLUMN rooms_tenths integer CHECK (rooms_tenths IS NULL OR rooms_tenths BETWEEN 5 AND 990);
ALTER TABLE unit ADD COLUMN co_ownership_numerator integer CHECK (co_ownership_numerator IS NULL OR co_ownership_numerator > 0);
ALTER TABLE unit ADD COLUMN co_ownership_denominator integer CHECK (co_ownership_denominator IS NULL OR co_ownership_denominator > 0);
ALTER TABLE unit ADD CONSTRAINT unit_co_ownership_pair
  CHECK (
    (co_ownership_numerator IS NULL) = (co_ownership_denominator IS NULL)
    AND (co_ownership_numerator IS NULL OR co_ownership_numerator <= co_ownership_denominator)
  );

-- Meter replacement chain: keeps historical consumption continuous across meter swaps.
ALTER TABLE meter ADD COLUMN replaced_meter_id uuid;
ALTER TABLE meter ADD COLUMN replaced_on date;
ALTER TABLE meter ADD FOREIGN KEY (tenant_id, replaced_meter_id) REFERENCES meter (tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE meter ADD CONSTRAINT meter_replacement_pair
  CHECK ((replaced_meter_id IS NULL) = (replaced_on IS NULL));
ALTER TABLE meter ADD CONSTRAINT meter_not_self_replace
  CHECK (replaced_meter_id IS NULL OR replaced_meter_id <> id);
CREATE UNIQUE INDEX meter_replaced_meter_idx ON meter (replaced_meter_id) WHERE replaced_meter_id IS NOT NULL;

-- Indexed rent (§ 557b BGB) consumer price index baseline on tenancy.
ALTER TABLE tenancy ADD COLUMN index_base_cpi numeric(8,3) CHECK (index_base_cpi IS NULL OR index_base_cpi > 0);
ALTER TABLE tenancy ADD COLUMN index_base_date date;
ALTER TABLE tenancy ADD CONSTRAINT tenancy_index_pair
  CHECK ((index_base_cpi IS NULL) = (index_base_date IS NULL));

-- Deposit interest credited to a tenancy (increases liability 355000, never landlord income).
CREATE TABLE deposit_interest (
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES organization (id),
  tenancy_id        uuid NOT NULL,
  credited_on       date NOT NULL,
  amount_cents      bigint NOT NULL CHECK (amount_cents > 0),
  note              text CHECK (note IS NULL OR length(trim(note)) > 0),
  journal_entry_id  uuid NOT NULL,
  reversal_entry_id uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (journal_entry_id),
  FOREIGN KEY (tenant_id, tenancy_id) REFERENCES tenancy (tenant_id, id),
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES journal_entry (tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_entry_id) REFERENCES journal_entry (tenant_id, id)
);
CREATE INDEX deposit_interest_tenancy_idx ON deposit_interest (tenancy_id);
CREATE TRIGGER deposit_interest_reversal BEFORE UPDATE OF reversal_entry_id ON deposit_interest
  FOR EACH ROW EXECUTE FUNCTION reversal_only_once();
CREATE TRIGGER deposit_interest_audit AFTER INSERT OR UPDATE OR DELETE ON deposit_interest
  FOR EACH ROW EXECUTE FUNCTION audit_record();

ALTER TABLE deposit_interest ENABLE ROW LEVEL SECURITY;
ALTER TABLE deposit_interest FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON deposit_interest
  USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY backup_read ON deposit_interest FOR SELECT TO hv_dump USING (true);
GRANT SELECT, INSERT ON deposit_interest TO hv_app;
GRANT UPDATE (reversal_entry_id) ON deposit_interest TO hv_app;
GRANT SELECT ON deposit_interest TO hv_dump;

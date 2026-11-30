-- Recovery codes for two-factor authentication, login attempts per IP
-- address for rate limiting, and an audit log of changes to financial data.

-- One-time codes that replace a TOTP code, e.g. after losing the phone.
-- Only a SHA-256 of user id and code is stored.
CREATE TABLE recovery_code (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES app_user (id),
  code_hash  bytea NOT NULL UNIQUE,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recovery_code_user_idx ON recovery_code (user_id);

-- Requests to login, registration and two-factor routes, per client IP address.
CREATE TABLE auth_attempt (
  id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ip  text NOT NULL CHECK (length(ip) BETWEEN 1 AND 100),
  at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_attempt_ip_idx ON auth_attempt (ip, at);
CREATE INDEX auth_attempt_at_idx ON auth_attempt (at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['recovery_code', 'auth_attempt'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY identity_only ON %I TO hv_auth USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON recovery_code TO hv_auth;
GRANT SELECT, INSERT, DELETE ON auth_attempt TO hv_auth;

-- Who changed which financial record when. Written by triggers, so every
-- write is covered, whether from the API or the worker. `user_id` comes from
-- the transaction setting app.user_id; NULL means the system (the worker).
CREATE TABLE audit_log (
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES organization (id),
  user_id    uuid,
  table_name text NOT NULL,
  operation  text NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  row_id     text NOT NULL,
  -- The row after the change (before it for DELETE); file contents are left out.
  data       jsonb NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);
CREATE INDEX audit_log_tenant_idx ON audit_log (tenant_id, at DESC);

CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change();

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT ON audit_log TO hv_app;

CREATE FUNCTION audit_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  INSERT INTO audit_log (tenant_id, user_id, table_name, operation, row_id, data)
  VALUES (
    r.tenant_id,
    nullif(current_setting('app.user_id', true), '')::uuid,
    TG_TABLE_NAME,
    TG_OP,
    CASE WHEN TG_TABLE_NAME = 'tenancy_party' THEN to_jsonb(r) ->> 'tenancy_id' ELSE to_jsonb(r) ->> 'id' END,
    to_jsonb(r) - 'content'
  );
  RETURN NULL;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'account', 'journal_entry', 'tenancy', 'tenancy_party', 'rent_component', 'rent_charge',
    'bank_account', 'bank_statement_file', 'transaction_assignment'
  ] LOOP
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t);
  END LOOP;
END $$;

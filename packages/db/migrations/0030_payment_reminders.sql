-- Payment reminder history with dunning levels (1..3) and optional dunning fees.

CREATE TABLE payment_reminder (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid        NOT NULL REFERENCES organization (id),
  tenancy_id       uuid        NOT NULL,
  level            smallint    NOT NULL CHECK (level IN (1, 2, 3)),
  issued_on        date        NOT NULL,
  pay_until        date        NOT NULL CHECK (pay_until >= issued_on),
  fee_cents        bigint      NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  total_open_cents bigint      NOT NULL CHECK (total_open_cents > 0),
  items            jsonb       NOT NULL,
  note             text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, tenancy_id) REFERENCES tenancy (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX payment_reminder_tenancy_idx ON payment_reminder (tenant_id, tenancy_id, issued_on DESC);

GRANT SELECT, INSERT, DELETE ON payment_reminder TO hv_app;
GRANT SELECT ON payment_reminder TO hv_dump;

ALTER TABLE payment_reminder ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_reminder FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payment_reminder FOR ALL TO hv_app
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
CREATE POLICY backup_read ON payment_reminder FOR SELECT TO hv_dump USING (true);

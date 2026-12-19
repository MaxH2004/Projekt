-- E-mail verification, confirmed e-mail changes, and password reset tokens.
-- Only SHA-256 hashes of tokens are stored; raw tokens are sent by e-mail only.

ALTER TABLE app_user ADD COLUMN email_verified_at timestamptz;
-- Existing accounts keep working without interruption.
UPDATE app_user SET email_verified_at = created_at WHERE email_verified_at IS NULL;

CREATE TABLE email_token (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  purpose      text NOT NULL CHECK (purpose IN ('verify_email', 'change_email', 'reset_password')),
  target_email text,
  token_hash   bytea NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_token_user_idx ON email_token (user_id, purpose);
CREATE INDEX email_token_expires_idx ON email_token (expires_at);

ALTER TABLE email_token ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_token FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_only ON email_token TO hv_auth USING (true) WITH CHECK (true);
CREATE POLICY backup_read ON email_token FOR SELECT TO hv_dump USING (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON email_token TO hv_auth;
GRANT SELECT ON email_token TO hv_dump;

-- Quick login via OAuth 2.0 / OpenID Connect (Google, Apple, Microsoft).

-- Allow OAuth-only accounts without a local password until the user sets one.
ALTER TABLE app_user ALTER COLUMN password_hash DROP NOT NULL;

CREATE TABLE oauth_identity (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid        NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  provider         text        NOT NULL CHECK (provider IN ('google', 'apple', 'microsoft')),
  provider_subject text        NOT NULL,
  provider_email   text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_subject),
  UNIQUE (user_id, provider)
);

CREATE INDEX oauth_identity_user_idx ON oauth_identity (user_id);

-- Short-lived PKCE + OIDC state & nonce store (supports both GET and Apple form_post callbacks).
CREATE TABLE oauth_state (
  state_hash    bytea       PRIMARY KEY,
  provider      text        NOT NULL CHECK (provider IN ('google', 'apple', 'microsoft')),
  code_verifier text        NOT NULL,
  nonce         text        NOT NULL,
  redirect_uri  text        NOT NULL,
  locale        text        NOT NULL DEFAULT 'de',
  link_user_id  uuid        REFERENCES app_user(id) ON DELETE CASCADE,
  expires_at    timestamptz NOT NULL
);

CREATE INDEX oauth_state_expires_idx ON oauth_state (expires_at);

GRANT SELECT, INSERT, DELETE ON oauth_identity TO hv_auth;
GRANT SELECT, INSERT, DELETE ON oauth_state TO hv_auth;
GRANT SELECT ON oauth_identity, oauth_state TO hv_dump;

ALTER TABLE oauth_identity ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_identity FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_only ON oauth_identity FOR ALL TO hv_auth USING (true) WITH CHECK (true);
CREATE POLICY backup_read ON oauth_identity FOR SELECT TO hv_dump USING (true);

ALTER TABLE oauth_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_state FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_only ON oauth_state FOR ALL TO hv_auth USING (true) WITH CHECK (true);
CREATE POLICY backup_read ON oauth_state FOR SELECT TO hv_dump USING (true);

-- Rate-limit windows per bucket and client address, shared by all API
-- processes. Not tenant data: reachable only as hv_auth, like sessions.

CREATE TABLE rate_limit_window (
  bucket   text NOT NULL CHECK (length(bucket) BETWEEN 1 AND 50),
  client   text NOT NULL CHECK (length(client) BETWEEN 1 AND 100),
  count    integer NOT NULL CHECK (count > 0),
  reset_at timestamptz NOT NULL,
  PRIMARY KEY (bucket, client)
);
CREATE INDEX rate_limit_window_reset_idx ON rate_limit_window (reset_at);

ALTER TABLE rate_limit_window ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limit_window FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_only ON rate_limit_window TO hv_auth USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limit_window TO hv_auth;

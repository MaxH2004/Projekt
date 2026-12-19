-- INSERT ... ON CONFLICT DO UPDATE in OAuth account linking requires UPDATE privilege on oauth_identity.
GRANT UPDATE ON oauth_identity TO hv_auth;

# 0004 – Web interface access, rate limit, recovery codes, audit log

Date: 2026-11-30

## Decisions

### Web interface talks to the API on the server

- The browser talks only to the web server (Next.js). Pages render on the
  server and forms are server actions; both call the API server-side
  (`apps/web/lib/api.ts`).
- The API's session token is kept in the web server's own cookie
  (`HttpOnly`, `SameSite=Lax`, `Secure` in production) and forwarded to the
  API. JavaScript in the browser never sees it.
- CSRF: server actions only accept requests whose `Origin` matches the host
  (Next.js), on top of `SameSite=Lax`. The API sends no CORS headers, so
  browsers cannot read its answers from other origins.

### Client address and rate limit

- Requests to login, registration and the two-factor routes are counted per
  client address in `auth_attempt` (database, so all API instances share the
  count). Above `AUTH_RATE_LIMIT` (default 30) in 15 minutes the API answers
  `429 rate_limited`. The count is kept in its own transaction, so failed
  requests count too.
- The client address is Express's `req.ip` under `TRUST_PROXY` (default
  `loopback`, i.e. the web server on the same host). The web server forwards
  `X-Forwarded-For` as Next.js gives it: filled from the connection, or the one
  a reverse proxy set. **In production a reverse proxy must set or append
  `X-Forwarded-For`**, and its address belongs in `TRUST_PROXY`; otherwise a
  client could choose its own address.
- The worker deletes records older than a day.

### Two-factor authentication

- Enabling returns ten recovery codes, shown once: ten characters from a
  32-letter alphabet without 0/O and 1/I (50 random bits), written
  `XXXXX-XXXXX`, accepted in any case and with or without separators. Only
  `SHA-256(user id : code)` is stored; a code works once.
- Login takes either a TOTP code or a recovery code; the web form has one
  field and decides by the format (six digits = TOTP).
- New codes (replacing all old ones) need a TOTP or recovery code. Switching
  two-factor off needs the password and a TOTP or recovery code.

### Security headers

- API: `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`,
  `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`,
  `Cache-Control: no-store`, no `X-Powered-By`.
- Web: a content security policy limited to the own origin (inline scripts
  and styles allowed, see backlog), `frame-ancestors 'none'`,
  `form-action 'self'`, `nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: strict-origin-when-cross-origin`, a restrictive
  `Permissions-Policy`, and HSTS in production.

### Sessions

- Expired sessions of a user are deleted at their next login; the worker
  deletes all expired sessions every hour.

### Audit log

- Database triggers write every INSERT, UPDATE and DELETE on the financial
  tables into `audit_log`: `account`, `journal_entry`, `tenancy`,
  `tenancy_party`, `rent_component`, `rent_charge`, `bank_account`,
  `bank_statement_file` (without the file content) and
  `transaction_assignment`. Allocations, refunds and bank transactions follow
  from these and are themselves insert-only.
- Triggers instead of application code, so no write path can skip the log,
  the worker's included.
- The acting user comes from the transaction setting `app.user_id`, which
  `TenantDb` sets from the request (`RequestContextInterceptor`,
  AsyncLocalStorage). Without a user (worker, registration) the entry counts
  as the system's.
- The log is insert-only and tenant-isolated like all tenant data;
  `GET /audit-log` returns the newest entries.

## Consequences

- Deployment needs a reverse proxy that sets `X-Forwarded-For`, and
  `TRUST_PROXY` set to match.
- Every financial write costs one more insert.

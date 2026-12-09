-- Checks whether a database login can run infra/scripts/create-roles.sql:
-- tries every statement it needs inside one transaction and rolls it back,
-- so nothing is changed. Use it on a managed database (e.g. Scaleway or
-- STACKIT) before the first deployment, with the most privileged login the
-- provider hands out:
--
--   psql "$ADMIN_URL" -f infra/scripts/check-database-privileges.sql
--
-- Every step is a plain top-level statement (no DO block): some providers
-- treat statements inside functions differently. psql runs each one in a
-- savepoint (ON_ERROR_ROLLBACK), so a failing step is reported and the rest
-- still run. Needs psql 10 or newer (\if).

\set ON_ERROR_STOP off
\set ON_ERROR_ROLLBACK on
\set QUIET on
\set failed false
\pset footer off

BEGIN;

\echo '== 1 server version (16 or newer needed)'
SELECT current_setting('server_version') AS server_version,
       current_setting('server_version_num')::int >= 160000 AS ok;

\echo '== 2 attributes of this login'
SELECT current_user AS login, rolsuper AS superuser, rolcreaterole AS createrole,
       rolcreatedb AS createdb, rolbypassrls AS bypassrls
FROM pg_roles WHERE rolname = current_user;

\echo '== 3 CREATE ROLE hv_privilege_check NOLOGIN'
CREATE ROLE hv_privilege_check NOLOGIN;
\if :ERROR
  \echo '   FAILED'
  \set failed true
\else
  \echo '   ok'
\endif

\echo '== 4 CREATE ROLE hv_privilege_check_owner LOGIN NOINHERIT'
CREATE ROLE hv_privilege_check_owner LOGIN NOINHERIT;
\if :ERROR
  \echo '   FAILED'
  \set failed true
\else
  \echo '   ok'
\endif

\echo '== 5 ALTER ROLE hv_privilege_check BYPASSRLS (no longer needed since migration 0022; expected to fail on managed databases)'
ALTER ROLE hv_privilege_check BYPASSRLS;
\if :ERROR
  \echo '   FAILED (expected on managed databases)'
\else
  \echo '   ok'
\endif

\echo '== 6 GRANT pg_read_all_data TO hv_privilege_check (no longer needed since migration 0022; may fail on managed databases)'
GRANT pg_read_all_data TO hv_privilege_check;
\if :ERROR
  \echo '   FAILED (expected on managed databases)'
\else
  \echo '   ok'
\endif

\echo '== 7 GRANT hv_privilege_check TO hv_privilege_check_owner WITH ADMIN OPTION'
GRANT hv_privilege_check TO hv_privilege_check_owner WITH ADMIN OPTION;
\if :ERROR
  \echo '   FAILED'
  \set failed true
\else
  \echo '   ok'
\endif

\echo '== 8 GRANT hv_privilege_check_owner TO <this login> (a CREATEROLE login must join a role before handing it ownership)'
-- The login by name: some providers refuse CURRENT_USER in GRANT ROLE.
-- WITH SET TRUE: a provider may already have made the login a member
-- without the right to switch to the role (Scaleway does); this adds it.
SELECT format('GRANT hv_privilege_check_owner TO %I WITH SET TRUE', current_user) \gexec
\if :ERROR
  \echo '   FAILED'
  \set failed true
\else
  \echo '   ok'
\endif

\echo '== 9 ALTER SCHEMA public OWNER TO hv_privilege_check_owner'
-- Before the database: once the login no longer owns the database it may
-- not change the schema either.
ALTER SCHEMA public OWNER TO hv_privilege_check_owner;
\if :ERROR
  \echo '   FAILED'
  \set failed true
\else
  \echo '   ok'
\endif

\echo '== 10 ALTER DATABASE (current) OWNER TO hv_privilege_check_owner'
SELECT format('ALTER DATABASE %I OWNER TO hv_privilege_check_owner', current_database()) \gexec
\if :ERROR
  \echo '   FAILED'
  \set failed true
\else
  \echo '   ok'
\endif

\echo '== 11 CREATE EXTENSION IF NOT EXISTS btree_gist'
CREATE EXTENSION IF NOT EXISTS btree_gist;
\if :ERROR
  \echo '   FAILED'
  \set failed true
\else
  \echo '   ok'
\endif

\echo '== 12 REVOKE CREATE ON SCHEMA public FROM PUBLIC'
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
\if :ERROR
  \echo '   FAILED'
  \set failed true
\else
  \echo '   ok'
\endif

\echo '== 13 roles of the application already present'
SELECT coalesce(string_agg(rolname, ', ' ORDER BY rolname), 'none') AS present
FROM pg_roles WHERE rolname IN ('hv_owner', 'hv_login', 'hv_app', 'hv_auth', 'hv_backup');

ROLLBACK;

\echo
\if :failed
  \echo 'VERDICT: the roles of the application cannot be set up with this login (see the FAILED steps).'
\else
  \echo 'VERDICT: the roles of the application can be set up with this login. Steps 5 and 6 concern only the backup role.'
\endif

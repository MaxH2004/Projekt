-- Checks whether a database login can run infra/scripts/create-roles.sql:
-- tries every statement it needs inside one transaction and rolls it back,
-- so nothing is changed. Use it on a managed database (e.g. STACKIT
-- PostgreSQL Flex) before the first deployment, with the most privileged
-- login the provider hands out:
--
--   psql "$ADMIN_URL" -f infra/scripts/check-database-privileges.sql
--
-- Every line is reported as ok or FAILED; the last line says whether
-- create-roles.sql can run as it is.

\set ON_ERROR_STOP on
\set QUIET on
BEGIN;

CREATE TEMPORARY TABLE privilege_check (step int, name text, ok boolean, detail text) ON COMMIT DROP;

DO $check$
DECLARE
  step int := 0;
  probe text := 'hv_privilege_check';
  probe_owner text := 'hv_privilege_check_owner';
  -- Runs one statement in a subtransaction and records the outcome.
  ok boolean;
  detail text;
BEGIN
  INSERT INTO privilege_check
  SELECT 1, 'server version 16 or newer', current_setting('server_version_num')::int >= 160000, current_setting('server_version');

  INSERT INTO privilege_check
  SELECT 2, 'login attributes', true,
         format('%s: superuser=%s createrole=%s createdb=%s bypassrls=%s', rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls)
  FROM pg_roles WHERE rolname = current_user;

  FOR step, detail IN VALUES
    (3, format('CREATE ROLE %I NOLOGIN', probe)),
    (4, format('CREATE ROLE %I LOGIN NOINHERIT', probe_owner)),
    (5, format('ALTER ROLE %I BYPASSRLS', probe)),
    (6, format('GRANT pg_read_all_data TO %I', probe)),
    (7, format('GRANT %I TO %I WITH ADMIN OPTION', probe, probe_owner)),
    (8, format('ALTER DATABASE %I OWNER TO %I', current_database(), probe_owner)),
    (9, format('ALTER SCHEMA public OWNER TO %I', probe_owner)),
    (10, 'CREATE EXTENSION IF NOT EXISTS btree_gist'),
    (11, 'REVOKE CREATE ON SCHEMA public FROM PUBLIC')
  LOOP
    BEGIN
      EXECUTE detail;
      ok := true;
    EXCEPTION WHEN OTHERS THEN
      ok := false;
      detail := detail || ': ' || SQLERRM;
    END;
    INSERT INTO privilege_check VALUES (step, split_part(detail, ':', 1), ok, CASE WHEN ok THEN NULL ELSE detail END);
  END LOOP;

  INSERT INTO privilege_check
  SELECT 12, 'roles of the application already present', true,
         coalesce(string_agg(rolname, ', ' ORDER BY rolname), 'none')
  FROM pg_roles WHERE rolname IN ('hv_owner', 'hv_login', 'hv_app', 'hv_auth', 'hv_backup');
END
$check$;

\pset footer off
SELECT step, CASE WHEN ok THEN 'ok' ELSE 'FAILED' END AS result, name, detail FROM privilege_check ORDER BY step;
SELECT CASE WHEN bool_and(ok) THEN 'create-roles.sql can run with this login'
            ELSE 'create-roles.sql cannot run as it is: see docs/adr/0004-staging-and-production-on-stackit.md' END AS verdict
FROM privilege_check;

ROLLBACK;

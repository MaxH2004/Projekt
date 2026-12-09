-- Backup reader. Managed databases give no superuser, so no role may bypass
-- row-level security (BYPASSRLS). Instead hv_dump reads every row of every
-- table through an explicit policy and can change nothing; the backup login
-- hv_backup (infra/scripts/create-roles.sql) is its member and runs
-- `pg_dump --enable-row-security`. Every later table needs the same policy;
-- packages/db/src/rls.test.ts checks that.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hv_dump') THEN
    CREATE ROLE hv_dump NOLOGIN;
  END IF;
END $$;

DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relrowsecurity
  LOOP
    EXECUTE format('CREATE POLICY backup_read ON %I FOR SELECT TO hv_dump USING (true)', t);
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA public TO hv_dump;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO hv_dump;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO hv_dump;

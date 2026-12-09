-- Creates the database logins for an environment. Run once per database as
-- a superuser or a role with CREATEROLE, before the first deployment:
--
--   psql "$ADMIN_URL" -v owner_password="..." -v app_password="..." -v backup_password="..." -f infra/scripts/create-roles.sql
--
-- hv_owner owns the schema and runs migrations. hv_login is what the API and
-- the worker connect as: it may switch to hv_app (tenant data) and hv_auth
-- (identity) and nothing else; row-level security applies to both.
-- hv_backup reads everything for pg_dump: row-level security is forced on
-- every table, so even the owner sees no rows without a tenant set. It does
-- not bypass row-level security (managed databases refuse BYPASSRLS); it is
-- a member of hv_dump, which every table lets read all rows through a policy
-- (migration 0022). Created when backup_password is passed.
-- Passwords come from the command line and are never stored in the repository.
--
-- Works on managed PostgreSQL 16+ with only CREATEROLE (tested on Scaleway):
-- statements are top level (no DO blocks), the admin login is named
-- explicitly instead of CURRENT_USER, and the schema owner changes before the
-- database owner. infra/scripts/check-database-privileges.sql checks the
-- same steps without changing anything.

\set ON_ERROR_STOP on

-- Creates missing roles and sets every password, so running the script again
-- rotates the passwords.
SELECT 'CREATE ROLE hv_owner LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hv_owner') \gexec
SELECT format('ALTER ROLE hv_owner LOGIN PASSWORD %L', :'owner_password') \gexec

SELECT 'CREATE ROLE hv_login LOGIN NOINHERIT' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hv_login') \gexec
SELECT format('ALTER ROLE hv_login LOGIN NOINHERIT PASSWORD %L', :'app_password') \gexec

\if :{?backup_password}
SELECT 'CREATE ROLE hv_backup LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hv_backup') \gexec
SELECT format('ALTER ROLE hv_backup LOGIN PASSWORD %L', :'backup_password') \gexec
-- Databases set up before migration 0022 gave hv_backup BYPASSRLS and
-- pg_read_all_data; take both away where they are still there.
SELECT 'ALTER ROLE hv_backup NOBYPASSRLS' FROM pg_roles WHERE rolname = 'hv_backup' AND rolbypassrls \gexec
SELECT 'REVOKE pg_read_all_data FROM hv_backup' WHERE pg_has_role('hv_backup', 'pg_read_all_data', 'MEMBER') \gexec
\else
\echo 'No backup_password: hv_backup is not created.'
\endif

-- The group roles are normally created by the first migration; create them
-- here too so the grants below work on an empty database.
SELECT 'CREATE ROLE hv_app NOLOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hv_app') \gexec
SELECT 'CREATE ROLE hv_auth NOLOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hv_auth') \gexec
SELECT 'CREATE ROLE hv_dump NOLOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hv_dump') \gexec

GRANT hv_app, hv_auth TO hv_login;
\if :{?backup_password}
GRANT hv_dump TO hv_backup;
\endif
-- The owner grants table rights to the group roles in migrations.
GRANT hv_app, hv_auth TO hv_owner WITH ADMIN OPTION;

-- Handing an object to hv_owner needs SET on hv_owner (PostgreSQL 16+). A
-- superuser has it anyway; a CREATEROLE login may be a member without it.
SELECT format('GRANT hv_owner TO %I WITH SET TRUE', current_user) \gexec

-- btree_gist is needed by the first migration; on a managed database the
-- admin login may create it, hv_owner may not.
CREATE EXTENSION IF NOT EXISTS btree_gist;
-- Before the owner changes, while this login still may revoke.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
-- Schema first: once the database belongs to hv_owner, a non-superuser
-- admin can no longer change the schema.
ALTER SCHEMA public OWNER TO hv_owner;
SELECT format('ALTER DATABASE %I OWNER TO hv_owner', current_database()) \gexec

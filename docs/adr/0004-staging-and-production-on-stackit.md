# 0004 – Staging and production on STACKIT

Date: 2026-12-02

The provider choice (STACKIT) is superseded by ADR 0005 (Scaleway); the
rest still applies.

## Context

ADR 0003 and the first test server ran the whole stack on one machine: the
database as a container, uploaded files on its disk, images built on the
server from a git checkout, backups on the same disk. That setup is unlike any
production setup, so it would test something other than what goes live. The
owner decided (2026-12-02) that the test server is not a separate kind of
setup but a small copy of production.

## Decisions

- **Staging is production with other credentials.** Both run
  `infra/docker/compose.deploy.yaml` with their own `.env`
  (`infra/docker/deploy.env.example`). Nothing else differs; staging keeps a
  shared login in front of it (`GATE=on`). The one-machine test server
  (`compose.server.yaml`, `backup-server.sh`) is removed.
  `infra/docker/compose.yaml` stays for checking the images locally.
- **Provider: STACKIT**, region `eu01` (Germany), for the server, the
  database and the object storage.
- **The server keeps no data.** It runs Caddy and the four application
  containers and can be replaced at any time. The database and the files are
  managed services.
- **Database: a managed PostgreSQL** (STACKIT PostgreSQL Flex, version 16),
  one instance per environment, reached with TLS (`sslmode=verify-full`).
  Its backups are the provider's.
- **Files: S3-compatible object storage** (STACKIT Object Storage), one bucket
  per environment. STACKIT credentials reach every bucket of their project;
  one project per environment keeps staging away from production data. The `s3` file storage in
  `packages/integrations` is real now (AWS SDK for JavaScript). A put never
  replaces an object (`If-None-Match: *`), as on the local disk.
- **Images are built once, by CI.** On `main`, after unit, API and
  end-to-end tests, the `images` job pushes `migrate`, `api`, `worker` and
  `web` to the GitHub container registry, tagged `sha-<commit>` and `main`. A
  server pulls a fixed `sha-` tag; rolling back means starting the previous
  tag. The images contain no personal data, so a registry outside the EU is
  acceptable; switching to the STACKIT container registry changes only the
  login and the registry name in CI and `.env`.
- **Checks before the first deployment**, because the provider's limits are
  not documented well enough to rely on:
  `infra/scripts/check-database-privileges.sql` tries every statement of
  `create-roles.sql` and rolls back; `infra/scripts/check-object-storage.mjs`
  writes, reads, tries to overwrite and deletes an object in the bucket.
- **Tests run against a real S3 server** (SeaweedFS, in `infra/compose.yaml`
  and CI), not only against a fake.

## Known risk: database roles on PostgreSQL Flex

STACKIT's documentation lists only the roles `login` and `createdb` for
PostgreSQL Flex users. `create-roles.sql` and the first migrations need more:
creating roles (`hv_owner`, `hv_login`, `hv_backup`, `hv_app`, `hv_auth`),
`BYPASSRLS` for the backup role, granting role membership and changing the
owner of the database and schema. Restoring a dump of our own also needs a
superuser (`pg_restore --disable-triggers`, see `docs/OPERATIONS.md`), so
without one only the provider's backups can be restored. Row-level security, the separation of
`hv_app` and `hv_auth` and the restricted login all depend on these roles.

Simulated with a login that has only `LOGIN CREATEDB`, the check fails on
every role statement. Whether a Flex user really has no more rights must be
checked on a real instance before anything else. If it fails there:

1. Ask STACKIT whether a user with `CREATEROLE` can be provided.
2. Otherwise run PostgreSQL ourselves on a separate STACKIT server with its
   own volume, backups and updates. The application server stays without
   data either way.

Weakening the roles (one login for everything, no forced row-level security)
is not an option: tenant isolation depends on them.

## Not decided

- Container registry for good: GitHub now, STACKIT possible.
- Backups of the bucket (versioning or a copy to a second bucket) and an
  independent database dump next to the provider's backups.
- Monitoring and error tracking.
- Several servers behind a load balancer; one is enough for stage 1.
- Infrastructure as code (Terraform with the STACKIT provider); the setup is
  done by hand in the portal for now.

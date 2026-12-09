# 0005 – Staging and production on Scaleway

Date: 2026-12-09

Supersedes the provider choice of ADR 0004. Everything else in 0004 stays:
staging is production with other credentials, the server keeps no data,
images are built once by CI, the database and the files are managed services.

## Context

ADR 0004 chose STACKIT. A STACKIT customer account needs a company with a
VAT ID, which the owner does not have. Among EU providers that accept
private persons, the owner chose Scaleway (2026-12-08): a French company,
data centres in the EU, a data processing agreement, and the same three
building blocks (instances, managed PostgreSQL, S3-compatible object
storage).

## Decisions

- **Provider: Scaleway**, region Paris (`fr-par`, zone `fr-par-1`), for the
  server, the database and the object storage. One Scaleway project per
  environment: API keys reach every bucket of their project.
- **Database: Scaleway Managed Database for PostgreSQL 17**, one instance per
  environment, access limited to the server's IP address ("Allowed IPs").
  The admin login has `CREATEROLE` but is no superuser; `create-roles.sql`
  and `check-database-privileges.sql` were adapted to that and both run
  there. Scaleway refuses `BYPASSRLS` and `pg_read_all_data`.
- **TLS to the database is verified.** Scaleway signs the database
  certificate with its own CA; the containers get it as
  `infra/docker/db-ca.pem` and the URLs use `sslmode=verify-full` with
  `sslrootcert`.
- **Files: Scaleway Object Storage**, one bucket per environment with
  versioning on and a lifecycle rule that removes old versions after 30 days
  (`infra/scripts/apply-bucket-lifecycle.mjs`). A put never replaces an
  object (`If-None-Match: *`); checked on Scaleway.
- **Server: one Scaleway instance** with 2 GB memory, Ubuntu 26.04 LTS, a
  security group that lets in only TCP 22, 80, 443 and UDP 443. Staging runs
  under an sslip.io name until there is a domain.
- **Staging follows green `main`** through a timer on the server
  (`infra/scripts/auto-deploy.sh`). Production keeps a fixed `sha-` tag and
  is updated by hand.
- **Container registry: GitHub** (ghcr.io), as in 0004. The images contain no
  personal data; Scaleway's registry would change only the login and the
  registry name.

## Consequences

- Without a superuser there is no `BYPASSRLS` role for `pg_dump`. Backups are
  the provider's, plus an own dump by a backup login that row-level security
  lets read everything through explicit policies (see `docs/OPERATIONS.md`,
  "Backups").
- The own dumps and a copy of the uploaded files go to a bucket in a
  separate Scaleway project in another region (Amsterdam), written with keys
  that may not delete; a compromised server or application key cannot remove
  them. Whoever controls the Scaleway account still can.
- The risk section of ADR 0004 (PostgreSQL Flex roles) no longer applies.

## Not decided

- Monitoring and error tracking beyond the deployment notice.
- Infrastructure as code (Terraform with the Scaleway provider); the setup is
  done by hand in the console for now.
- A domain for production.

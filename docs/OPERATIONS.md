# Operations

How to run an environment (staging and production). Decisions behind it are
in `docs/adr/0003-containers-and-operations.md`,
`docs/adr/0004-staging-and-production-on-stackit.md` and
`docs/adr/0005-staging-and-production-on-scaleway.md` (provider).

## Parts

| Part | Image target | Connects as | Notes |
| --- | --- | --- | --- |
| Database | `postgres:16` | – | Needs the extension `btree_gist`. |
| Migration | `migrate` | `hv_owner` | Runs once per deployment, before the API starts. |
| API | `api` | `hv_login` | Port 3001, `GET /health` answers 503 without database. |
| Worker | `worker` | `hv_login` | Scheduled jobs; any number of instances. |
| Web interface | `web` | – (talks to the API) | Port 3000. The only part reachable from outside, behind HTTPS. |

## First setup of a database

1. Create the database and run `infra/scripts/create-roles.sql` as a
   superuser or, on a managed database, as its admin login (`CREATEROLE`),
   with the passwords `owner_password`, `app_password` and
   `backup_password`. Running it again sets new passwords (pass the same ones
   to keep them).
2. Run the migration image (or `pnpm db:migrate`) with
   `DATABASE_URL` of `hv_owner`.

The roles:

- `hv_owner` owns the schema and runs migrations. Never used by the running
  applications.
- `hv_login` is what API and worker connect as. It holds no rights of its own;
  it switches per transaction to `hv_app` (tenant data, row-level security per
  organization) or `hv_auth` (users and sessions).
- `hv_backup` reads all rows for `pg_dump` and can change nothing. Row-level
  security is forced on every table, so even the owner sees no rows without an
  organization set. `hv_backup` does not bypass it (managed databases refuse
  `BYPASSRLS`): it is a member of `hv_dump`, and every table has a policy that
  lets `hv_dump` read all rows (migration 0022; a test fails for a table
  without one). `backup.sh` therefore runs `pg_dump --enable-row-security`.

## Configuration

| Variable | Used by | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | API, worker, migration | Connection as described above. |
| `AUTH_SECRET_KEY` | API | 32 random bytes, base64; encrypts two-factor secrets. Losing it disables every user's two-factor login. |
| `COOKIE_SECURE` | API, web | `true` unless testing over plain HTTP. |
| `TRUST_PROXY` | API | Proxies whose `X-Forwarded-For` the API believes, e.g. `loopback` or `uniquelocal`. Rate limits are keyed by the client address it yields. |
| `API_URL` | web | Where the web server reaches the API. The browser never talks to the API. |
| `HOST`, `PORT` | API | Listen address. |
| `FILE_STORAGE`, `FILE_STORAGE_DIR` | API | Uploaded files: `local` with a directory (a volume in the container), `s3` for object storage, `none` to refuse uploads. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | API | With `FILE_STORAGE=s3`: the bucket. Scaleway Paris: endpoint `https://s3.fr-par.scw.cloud`, region `fr-par`. Path style only for stores that need it. |
| `WORKER_INTERVAL_MINUTES` | worker | How often the jobs run (default 60). |

The reverse proxy in front of the web interface must set or append
`X-Forwarded-For` (nginx: `proxy_set_header X-Forwarded-For
$proxy_add_x_forwarded_for;`, Caddy does it by default); the web server passes
it on to the API, which takes the address the nearest untrusted hop reported.
Never publish the web interface without such a proxy: a client could then
send its own `X-Forwarded-For` and choose the address it is rate-limited by.

## Whole stack with Docker Compose

```bash
cp infra/docker/.env.example infra/docker/.env
docker compose -f infra/docker/compose.yaml --env-file infra/docker/.env up --build -d
```

The database container creates the roles on first start
(`infra/docker/init-roles.sh`). Only the web interface is published, on
`127.0.0.1:${WEB_PORT}`.

## Staging and production (Scaleway)

Staging and production are the same setup with different credentials
(ADR 0004; provider: ADR 0005). One server runs Caddy and the application
containers from `infra/docker/compose.deploy.yaml`; it keeps no data. The
database is a managed PostgreSQL, the files are in object storage. Staging
has a shared login in front of it (`GATE=on`).

Names in the Scaleway console change now and then. Create everything in
region Paris (`fr-par`, zone `fr-par-1`) and in one Scaleway project per
environment, so staging credentials can never reach production data.

1. **Database.** Managed Database for PostgreSQL, version 17, single node is
   enough for staging. Note the admin user and password. Under "Allowed
   IPs", allow only the server's address (`<ip>/32`) once it exists; for the
   checks below from your own computer, temporarily its address as well.
   Create the database `hv` (`CREATE DATABASE hv` while connected to `rdb`,
   the database Scaleway provides).
2. **Check the database rights**, then **create the roles**. Any machine with
   access and Docker can run psql from the `postgres:17` image; the password
   is asked for, not put on the command line:
   ```bash
   sudo docker run --rm -it -v /opt/hv/infra/scripts:/s:ro postgres:17 psql "postgres://<admin>@<host>:<port>/hv?sslmode=require" -f /s/check-database-privileges.sql
   ```
   It changes nothing; steps 5 and 6 (`BYPASSRLS`, `pg_read_all_data`) fail
   on Scaleway and are not needed. Then generate two passwords (e.g.
   `OWNER_PW=$(openssl rand -hex 24)`, the same for `LOGIN_PW` and
   `BACKUP_PW`), keep them in a password manager and run
   ```bash
   sudo docker run --rm -it -v /opt/hv/infra/scripts:/s:ro postgres:17 psql "postgres://<admin>@<host>:<port>/hv?sslmode=require" -v owner_password=$OWNER_PW -v app_password=$LOGIN_PW -v backup_password=$BACKUP_PW -f /s/create-roles.sql
   ```
3. **Object storage.** Create a bucket, e.g. `hv-staging-files`, with
   versioning on. For access: IAM, an application, a policy for it with the
   permission set `ObjectStorageFullAccess` scoped to the environment's
   project, and an API key of that application (access key `SCW…` and
   secret key; the secret is shown once). If the bucket encrypts with a Key
   Manager key, the policy also needs the Key Manager permission to use that
   key; without it every upload is refused with `Forbidden`.
   The backup bucket lives in a project of its own, see "Backups".
4. **Server.** An instance in `fr-par-1` with 2 vCPUs and 2 GB memory or
   more (1 GB is too little), Ubuntu 26.04 LTS (24.04 works too), 20 GB disk,
   your SSH key, a public IPv4. A security group with inbound policy drop,
   outbound accept, and inbound rules accepting TCP 22, 80, 443 and UDP 443
   from anywhere; Scaleway's own rules that block outgoing SMTP stay. Add the
   server's address to the database's Allowed IPs.
5. **Domain.** A DNS A record (e.g. `staging.example.de`) to the server's IP.
   Staging can do without a domain: `<ip-with-dashes>.sslip.io` (e.g.
   `203-0-113-10.sslip.io`) resolves to that IP through a free public
   service, and Let's Encrypt issues certificates for it. Production needs a
   domain of its own.
6. **Prepare the server.** The repository is private: create a read-only
   deploy key on the server and add its public half under the repository's
   Settings → Deploy keys (without write access):
   ```bash
   sudo ssh-keygen -t ed25519 -N "" -f /root/.ssh/hv_deploy -C "hv-staging-deploy"
   sudo GIT_SSH_COMMAND="ssh -i /root/.ssh/hv_deploy -o IdentitiesOnly=yes" git clone git@github.com:MaxH2004/Projekt.git /opt/hv
   sudo git -C /opt/hv config core.sshCommand "ssh -i /root/.ssh/hv_deploy -o IdentitiesOnly=yes"
   sudo bash /opt/hv/infra/scripts/setup-server.sh
   ```
7. **Registry access.** The images are private packages on GitHub. Create a
   classic token with only `read:packages` (the registry does not take
   fine-grained tokens) and log in once:
   ```bash
   sudo docker login ghcr.io -u <github-user>
   ```
   The token expires; `auto-deploy.sh` warns 30 days before (see
   "Automatic updates").
8. **Secrets.** `sudo cp /opt/hv/infra/docker/deploy.env.example /opt/hv/infra/docker/.env`,
   `sudo chmod 600` it and fill in every value. Put the database's CA
   certificate ("Download TLS certificate" on the database page) next to it
   as `infra/docker/db-ca.pem`, readable by all (`chmod 644`, it is public);
   the database URLs end in
   `?sslmode=verify-full&sslrootcert=/etc/hv/db-ca.pem`. `TAG` is a `sha-` tag
   from a green CI run on `main` (the run summary names it). The gate's
   password hash comes from `sudo docker run --rm -it caddy:2 caddy
   hash-password` and goes in single quotes. Keep a copy of `.env` outside
   the server.
9. **Check the bucket** with the settings from `.env`:
   ```bash
   cd /opt/hv
   sudo docker compose -f infra/docker/compose.deploy.yaml --env-file infra/docker/.env run --rm --no-deps api node /app/infra/scripts/check-object-storage.mjs
   ```
    Then set the rule that removes old versions of deleted or replaced files
    for good after 30 days (needed when the bucket has versioning):
    ```bash
    sudo docker compose -f infra/docker/compose.deploy.yaml --env-file infra/docker/.env run --rm --no-deps api node /app/infra/scripts/apply-bucket-lifecycle.mjs
    ```
10. **Start:**
    ```bash
    sudo docker compose -f infra/docker/compose.deploy.yaml --env-file infra/docker/.env up -d
    ```
    `https://<domain>` asks for the shared login, then shows the application's
    login page. `… ps` lists all services as running or healthy (`migrate` as
    exited 0).

**Update:** set the new `TAG` in `.env`, then the command of step 10 again.
Migrations run before the API starts. **Roll back** by setting the previous
tag; this works only while the newer migrations are compatible with the old
code, so a migration must never break the version before it.

**Automatic updates (staging only):** once step 10 works,
```bash
sudo bash /opt/hv/infra/scripts/install-auto-deploy.sh
```
installs a systemd timer that runs `infra/scripts/auto-deploy.sh` every five
minutes. CI moves the image tag `main` only after verify and e2e are green;
the script reads the commit from that image's label, checks out the same
commit in `/opt/hv` and starts its `sha-` tag, ignoring `TAG` in `.env`.
It then waits up to three minutes for `migrate` to exit 0, `api` to be healthy
and the other services to run. If they do not, it starts the previous commit
again and leaves the failed one alone until `main` moves on. With
`NOTIFY_URL` set in `.env` (e.g. an ntfy.sh topic, read with the ntfy app) it
posts a message then, when pulling from the registry fails, and once a day
from 30 days before the registry token expires (it asks GitHub for the
token's expiry once a day). Log:
`journalctl -u hv-auto-deploy`; off: `sudo systemctl disable --now
hv-auto-deploy.timer`. `/opt/hv` is then on a detached commit; for manual
work, `git -C /opt/hv checkout main` first. Production stays on a fixed `TAG`.

**Replace the server:** steps 4–10 on a new machine with the same `.env`;
nothing is lost, because nothing is stored on it. Update the database ACL to
the new IP address.

**Production:** the same steps in a second project, with `GATE=off` only
once e-mail verification and password reset exist (`docs/BACKLOG.md`).

## Backups

Two things need backing up: the database and the uploaded files (the bucket,
or with `FILE_STORAGE=local` the directory `FILE_STORAGE_DIR`). On staging and
production the managed database is backed up by the provider. Next to that,
every night `infra/scripts/backup-to-bucket.sh` writes an independent dump as
`hv_backup`, uploads it to the backup bucket and copies every uploaded file
that is not there yet to `files/<key>` in it; the server keeps the last seven
dumps in `/var/lib/hv/backups`. Every Sunday
`infra/scripts/restore-check-from-bucket.sh` downloads the newest dump from the
backup bucket, restores it into a throwaway `postgres:17` container on the
server and runs `restore-check.sh` there; it fails when the newest dump is
older than two days. Both post failures to `NOTIFY_URL`. They run in the api
image of the commit auto-deploy records in `/var/lib/hv/deployed-commit`, not
`TAG` from `.env`.

The backup bucket is out of reach of the application's keys: it lives in a
Scaleway project of its own, in another region, and the server's keys for it
may write and read but neither delete nor change the bucket. Versioning keeps
the old version when an object is overwritten. The bucket removes every object
30 days after it was written (`BACKUP_DAYS`) and each replaced version 30 days
later; a file that still exists in the application is copied again the next
night, so only deleted files vanish, after at most 60 days. Each nightly run
checks the rules and that the keys cannot delete, and reports otherwise.

Setting it up, once per environment:

1. In the console: Organization, Projects, create a project, e.g.
   `hv-staging-backups`. Switch to it.
2. Object Storage: create a bucket in **Amsterdam (`nl-ams`)**, e.g.
   `hv-staging-backup-<random>` (bucket names are global), with versioning
   **on**.
3. IAM: create an application, e.g. `hv-staging-backup`, and a policy for it
   with a rule scoped to the new project and the permission set
   `ObjectStorageFullAccess` (for the next step only). Create an API key of
   the application.
4. In `.env` on the server set `BACKUP_S3_ENDPOINT=https://s3.nl-ams.scw.cloud`,
   `BACKUP_S3_REGION=nl-ams`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID` and
   `BACKUP_S3_SECRET_ACCESS_KEY` (the key of step 3), then set the rules:
   ```bash
   sudo bash /opt/hv/infra/scripts/backup-to-bucket.sh --set-up-bucket
   ```
5. Edit the policy of step 3: replace `ObjectStorageFullAccess` by
   `ObjectStorageObjectsRead`, `ObjectStorageObjectsWrite` and
   `ObjectStorageBucketsRead`. Changes take up to a minute.
6. Run both by hand, then install the timers:
   ```bash
   sudo bash /opt/hv/infra/scripts/backup-to-bucket.sh
   sudo bash /opt/hv/infra/scripts/restore-check-from-bucket.sh
   sudo bash /opt/hv/infra/scripts/install-backup.sh
   ```
   The backup ends with `ok:`; if it reports the bucket as not protected, the
   policy of step 5 has not taken effect yet.

Files are never changed after upload, so copying new files is enough; a file
without a row in `document` can be deleted, a row without a file is a loss.
Without a server, by hand:

```bash
DATABASE_URL=postgres://hv_backup:...@host/hv infra/scripts/backup.sh /var/backups/hv
ADMIN_URL=postgres://postgres:...@host/postgres infra/scripts/restore-check.sh /var/backups/hv/hv-<time>.dump
```

`restore-check.sh` restores into a scratch database and checks that every
journal entry balances, that row-level security is forced everywhere and that
all triggers are enabled again; then it drops the scratch database. Run it
after every change to the backup setup; on staging and production the timer
above runs it weekly. CI runs both scripts on every push.

Use `pg_dump` and `pg_restore` of the server's major version (16): a newer
`pg_dump` writes settings such as `transaction_timeout` that an older server
refuses when the dump is restored.

Restoring for real: create the roles first (`create-roles.sql`), then
`pg_restore --disable-triggers` as a superuser into an empty database. A
managed database has no superuser: restore it from the provider's backups,
and use our own dump with a PostgreSQL of our own (e.g. the `postgres:17`
image), for instance to check it or to move providers.
Triggers must stay off while loading, because the ledger accepts journal lines
only in the transaction of their entry and the audit log would record every
row again.

## Checks in CI

`.github/workflows/ci.yml` runs on every push: `pnpm verify`, a dependency
audit (failing on known vulnerabilities in production dependencies), the
end-to-end tests against real servers connected as `hv_login`, backup and
restore check, and a build of all images. The jobs run side by side; on
`main` the `images` job waits until `verify` and `e2e` of the same run have
passed and only then pushes to `ghcr.io/maxh2004/projekt/<target>` with the
tags `sha-<commit>` and `main`. If a test fails, nothing is pushed.

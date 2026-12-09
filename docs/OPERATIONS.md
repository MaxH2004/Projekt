# Operations

How to run an environment (staging and production). Decisions behind it are
in `docs/adr/0003-containers-and-operations.md` and
`docs/adr/0004-staging-and-production-on-stackit.md`.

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
   with the passwords `owner_password` and `app_password`. Pass
   `backup_password` too only where the login is a superuser: `hv_backup`
   needs `BYPASSRLS`, which managed databases do not give; there the
   provider's backups take its place. Running it again sets new passwords.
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
  organization set; a dump needs this role.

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
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | API | With `FILE_STORAGE=s3`: the bucket. STACKIT: endpoint `https://object.storage.eu01.onstackit.cloud`, region `eu01`. Path style only for stores that need it. |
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

## Staging and production (STACKIT)

Staging and production are the same setup with different credentials
(`docs/adr/0004-staging-and-production-on-stackit.md`). One server runs Caddy
and the application containers from `infra/docker/compose.deploy.yaml`; it
keeps no data. The database is a managed PostgreSQL, the files are in object
storage. Staging has a shared login in front of it (`GATE=on`).

The STACKIT steps are described in general terms; names in the portal may
differ. Create everything in region `eu01` and in one STACKIT project per
environment, so staging credentials can never reach production data.

1. **Database.** Create a PostgreSQL Flex instance, version 16, with the
   smallest size that has backups. Allow access only from the server's
   public IP address (the ACL), once the server exists. Create a user with
   the most rights offered and a database `hv`.
2. **Check the database rights** before anything else, from any machine with
   access:
   ```bash
   psql "postgres://<user>:<password>@<host>:5432/hv?sslmode=verify-full" -f infra/scripts/check-database-privileges.sql
   ```
   It changes nothing. If the verdict says `create-roles.sql` cannot run, stop
   here: the ADR lists what to do. Otherwise run `create-roles.sql` with that
   user, without `backup_password`:
   ```bash
   psql "postgres://<user>:<password>@<host>:<port>/hv?sslmode=require" -v owner_password=... -v app_password=... -f infra/scripts/create-roles.sql
   ```
3. **Object storage.** Create a bucket, e.g. `hv-staging-files`, and
   credentials (a credentials group). They reach every bucket of the project,
   which is why each environment has its own project. Note access key and
   secret; the secret is shown once. If the bucket encrypts with a Key Manager key,
   the credentials also need the Key Manager permission to use that key;
   without it every upload is refused with `Forbidden`.
4. **Server.** Ubuntu 24.04, 2 vCPUs, 4 GB RAM, 20 GB disk, SSH key, public
   IP. Security group: inbound TCP 22, 80, 443 and UDP 443. The server no
   longer builds images, so less memory would do; 4 GB leaves room.
5. **Domain.** A DNS A record (e.g. `staging.example.de`) to the server's IP.
   Staging can do without a domain: `<ip-with-dashes>.sslip.io` (e.g.
   `203-0-113-10.sslip.io`) resolves to that IP through a free public
   service, and Let's Encrypt issues certificates for it. Production needs a
   domain of its own.
6. **Prepare the server:**
   ```bash
   sudo git clone https://github.com/MaxH2004/Projekt.git /opt/hv
   sudo bash /opt/hv/infra/scripts/setup-server.sh
   ```
   The repository is private: use a read-only deploy key. The server needs
   only `infra/docker/` from it.
7. **Registry access.** The images are private packages on GitHub. Create a
   fine-grained or classic token with only `read:packages` and log in once:
   ```bash
   sudo docker login ghcr.io -u <github-user>
   ```
8. **Secrets.** `sudo cp /opt/hv/infra/docker/deploy.env.example /opt/hv/infra/docker/.env`,
   `sudo chmod 600` it and fill in every value. Put the database's CA
   certificate (Scaleway: "Download TLS certificate" on the database page)
   next to it as `infra/docker/db-ca.pem`, readable by all (`chmod 644`, it is
   public); the database URLs end in
   `?sslmode=verify-full&sslrootcert=/etc/hv/db-ca.pem`. `TAG` is a `sha-` tag from a
   green CI run on `main` (the run summary names it). Keep a copy of `.env`
   outside the server.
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
commit in `/opt/hv` and starts its `sha-` tag, ignoring `TAG` in `.env`. Log:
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
production the managed database is backed up by the provider; bucket backups
and an independent dump are not set up yet (`docs/BACKLOG.md`). Files are never changed
after upload, so copying new files incrementally is enough; a file without a
row in `document` can be deleted, a row without a file is a loss.

```bash
DATABASE_URL=postgres://hv_backup:...@host/hv infra/scripts/backup.sh /var/backups/hv
ADMIN_URL=postgres://postgres:...@host/postgres infra/scripts/restore-check.sh /var/backups/hv/hv-<time>.dump
```

`restore-check.sh` restores into a scratch database and checks that every
journal entry balances, that row-level security is forced everywhere and that
all triggers are enabled again; then it drops the scratch database. Run it
after every change to the backup setup and regularly, e.g. weekly. CI runs
both scripts on every push.

Use `pg_dump` and `pg_restore` of the server's major version (16): a newer
`pg_dump` writes settings such as `transaction_timeout` that an older server
refuses when the dump is restored.

Restoring for real: create the roles first (`create-roles.sql`), then
`pg_restore --disable-triggers` as a superuser into an empty database.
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

# Operations

How to run an environment (test server, later production). Decisions behind
it are in `docs/adr/0003-containers-and-operations.md`.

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
   superuser, with three passwords (`owner_password`, `app_password`,
   `backup_password`). Running it again sets new passwords.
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
| `FILE_STORAGE`, `FILE_STORAGE_DIR` | API | Uploaded files: `local` with a directory (a volume in the container), `none` to refuse uploads. `s3` is prepared but not connected. |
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

## Test server (e.g. on STACKIT)

One virtual machine runs the whole Compose stack; Caddy in front of it gets a
certificate from Let's Encrypt and asks for one shared login, so the test
server is not open to the public. Files: `infra/docker/compose.server.yaml`,
`infra/docker/Caddyfile`, `infra/scripts/setup-server.sh`,
`infra/scripts/backup-server.sh`. The STACKIT steps below are described in
general terms; the names in their portal may differ.

1. **Server.** In the STACKIT portal create a server with Ubuntu 24.04, at
   least 2 vCPUs, 4 GB RAM (building the web image needs it) and 40 GB disk,
   with an SSH key and a public IP address. Its security group allows inbound
   TCP 22, 80 and 443 (and UDP 443 for HTTP/3).
2. **Domain.** Point a DNS A record (e.g. `test.example.de`) to the public IP.
   Caddy can only get a certificate once the name resolves.
3. **Code.** On the server, as a normal user with sudo:
   ```bash
   sudo git clone https://github.com/MaxH2004/Projekt.git /opt/hv
   ```
   The repository is private: create a read-only deploy key on GitHub for the
   server, or a fine-grained token with read access, and use it for the clone.
4. **Prepare the machine:** `sudo bash /opt/hv/infra/scripts/setup-server.sh`
   (Docker, firewall, automatic security updates, nightly backup).
5. **Secrets.** `sudo cp /opt/hv/infra/docker/.env.example /opt/hv/infra/docker/.env`,
   `sudo chmod 600` it, and fill in every value: passwords and
   `AUTH_SECRET_KEY` with `openssl rand -base64 32`, `DOMAIN`, `ACME_EMAIL`,
   `GATE_USER`, and `GATE_PASSWORD_HASH` from
   `docker run --rm caddy:2 caddy hash-password --plaintext '<password>'`
   (in single quotes). Keep a copy of `.env` outside the server:
   without `AUTH_SECRET_KEY` nobody can log in with two-factor authentication.
6. **Start:**
   ```bash
   cd /opt/hv
   sudo docker compose -f infra/docker/compose.yaml -f infra/docker/compose.server.yaml --env-file infra/docker/.env up --build -d
   ```
   The first build takes several minutes.
7. **Check:** `https://<domain>` asks for the shared login, then shows the
   login page of the application. `sudo docker compose … ps` lists all
   services as running or healthy (`migrate` as exited 0).
8. **Backups** run nightly into `/var/backups/hv` (database dump and uploaded
   files, 14 days). Copy them off the server as well, e.g. to STACKIT object
   storage. Test a restore with `infra/scripts/restore-check.sh`.

**Update** to a new version: `cd /opt/hv && sudo git pull`, then the command
of step 6 again. Migrations run before the API starts.

**Restore** on a new server: steps 1–7, then
`sudo docker compose … exec -T postgres pg_restore --username=postgres --dbname=hv --disable-triggers < hv-<time>.dump`
into the empty database before the API starts, and unpack `files-<time>.tar.gz`
into the `files` volume.

## Backups

Two things need backing up: the database and the directory of uploaded files
(`FILE_STORAGE_DIR`, in Compose the volume `files`). Files are never changed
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
restore check, and a build of all images.

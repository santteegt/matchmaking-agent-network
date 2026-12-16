# Deploying the Agent Matchmaker

One container, one SQLite file on one volume, one replica. The community controls the host and the data.

## Shape of the deployment

| Setting           | Value                                                                                                             |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- |
| Image             | built from the root `Dockerfile`                                                                                  |
| Replicas          | exactly 1: SQLite, the rate limits and the maintenance job live in one process, and a second instance breaks them |
| Volume            | mounted at `/data`; the database is `/data/matchmaker.db`                                                         |
| Port              | `8787`                                                                                                            |
| Health check path | `/healthz`, answers `{"ok":true}`                                                                                 |
| Migrations        | applied at start; there is no separate release step                                                               |

## Run it with Docker

```bash
docker build -t agent-matchmaker .
docker run --rm -p 8787:8787 -v matchmaker-data:/data --env-file .env \
  -e DATABASE_PATH=/data/matchmaker.db agent-matchmaker
```

The `.env` defaults are development settings. For production, put the container behind a proxy that terminates HTTPS and set the variables below.

## Production variables

The service refuses to start in production with the console mailer, `SECURE_COOKIES=false`, an `http:` origin, or, when a portal is configured, a launch secret that is missing, shorter than 32 characters, or contains `dev-only` or `change-me`.

| Variable                                                           | Production value                                                                                                                  |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                         | `production` (set by the image)                                                                                                   |
| `PUBLIC_ORIGIN`                                                    | the service's own `https://` origin, with no path and no trailing slash                                                           |
| `BASE_PATH`                                                        | empty, or a path such as `/market` when a proxy serves the service under a prefix                                                 |
| `COMMUNITY_ID`, `COMMUNITY_NAME`                                   | the community this instance serves                                                                                                |
| `SECURE_COOKIES`                                                   | `true`                                                                                                                            |
| `TRUST_PROXY`                                                      | `true` only behind a proxy that appends the client address to `X-Forwarded-For`; guest rate limits depend on it                   |
| `WEB_THEME`                                                        | a theme pack under `apps/service/static/themes/`; see [theming.md](theming.md)                                                    |
| `MAIL_TRANSPORT`, `SMTP_URL`                                       | `smtp` and the address of your mail server                                                                                        |
| `MAIL_FROM`                                                        | a sender address on a domain you have verified with your mail provider                                                            |
| `PORTAL_ISSUER`, `PORTAL_NAME`, `PORTAL_URL`, `PORTAL_MODULE_SLUG` | optional: the community's portal; see [portal-module.md](portal-module.md). Leave `PORTAL_ISSUER` unset for invite-only admission |
| `MATCHMAKER_MODULE_LAUNCH_SECRET`                                  | only with a portal: a random value of 32 or more characters, for example from `openssl rand -base64 48`                           |
| `ADMIN_EMAILS`, `ADMIN_PORTAL_SUBJECTS`                            | the first admins: an e-mail is promoted once its owner has used a one-time link, a portal subject at its first launch             |
| the rest                                                           | limits and operations, documented in `.env.example`                                                                               |

Store secrets in your platform's secret store, never in the repository.

## The first admin

Invites are issued by admins, so a new community starts by creating one. Inside the container:

```bash
node --import tsx src/cli/admin-create.ts --handle yourhandle --email you@example.org
```

It prints a sign-in link that works once, within 15 minutes, and is refused once an admin exists. With a portal you can list the first admin in `ADMIN_PORTAL_SUBJECTS` instead.

## Example: Railway

1. Create a service from your fork or with `railway up`. Railway detects the root `Dockerfile`.
2. Set the replica count to 1 and the health check path to `/healthz`.
3. Add a volume mounted at `/data`, and set `RAILWAY_RUN_UID=0`: the image runs as a non-root user and Railway mounts volumes as root.
4. Generate a public domain and set it as `PUBLIC_ORIGIN`.
5. Set the variables above, with `TRUST_PROXY=true`, then deploy.

Railway can also describe a service as code (the `railway` package in `devDependencies`). If the project holds other services, plan first and check that the plan destroys nothing.

## Backup and restore

`admin:backup` writes a consistent copy to `/data/backup-<YYYYMMDD-HHmmss>.db` while the service runs. Inside the container, call the file directly:

```bash
node --import tsx src/cli/admin-backup.ts
```

Copy the file off the volume and compare checksums. A backup contains members' e-mail addresses and hashed credentials, so keep it private. Delete old copies from `/data` so the volume does not fill.

To restore:

1. Stop the service.
2. Replace `/data/matchmaker.db` with the backup, and delete `/data/matchmaker.db-wal` and `/data/matchmaker.db-shm`.
3. Start the service. Migrations bring an older backup up to date.
4. Check `/healthz`, then the admin overview.

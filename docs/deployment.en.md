# Deployment Guide

[Back to README](../README.en.md) · [Usage Guide](usage.en.md) · [MCP Guide](mcp.en.md) | [简体中文](deployment.md)

This guide explains how to deploy, back up, restore, and upgrade MinTODO using Docker Compose or `pnpm`. Run all commands from the repository root.

## Deploy MinTODO

For production deployments, **Docker Engine + Docker Compose v2** behind an **HTTPS reverse proxy** (such as Nginx or Caddy) is recommended.

### 1. Configure Environment Variables and Start

```bash
cp .env.en.example .env
# Edit .env as needed, then start the service
docker compose up -d
docker compose ps
```

> [!NOTE]
> - [`compose.yaml`](../compose.yaml) pulls the prebuilt multi-platform Docker Hub image `gouou7/mintodo:latest` by default (`linux/amd64` and `linux/arm64`; you can pin a specific release tag if preferred). To build locally from source, see [Build the Image Locally from Source](#build-the-image-locally-from-source).
> - The service binds to `127.0.0.1` on the host using the port set by `HOST_PORT` in `.env` (default `8788`). Verify health with `curl http://127.0.0.1:8788/api/health`, replacing `8788` if customized.

Full templates are available in [English](../.env.en.example) and [Chinese](../.env.example). Common environment variables are listed below.

| Variable | Default | Description |
| --- | --- | --- |
| `HOST_PORT` | `8788` | Host port on `127.0.0.1` published by Compose |
| `PUID` / `PGID` | `1000` / `1000` | Numeric UID / GID for the container process to match a host account |
| `VAPID_SUBJECT` | `mailto:admin@example.com` | Administrator contact email for Web Push with the `mailto:` prefix; use a real address when enabling reminders so push services accept requests |
| `ALLOW_REGISTRATION` | `false` | Whether to allow public sign-ups. Administrators can generate activation codes under **Settings → Admin → Add user** |
| `TOTP_ENCRYPTION_KEY` | empty | Server-side encryption key for TOTP secrets. Generate a 64-character hex string with `openssl rand -hex 32` before enabling two-step verification |
| `LOG_LEVEL` | `info` | Log level: `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent`; temporarily set to `debug` when troubleshooting |
| `LOG_FORMAT` | `pretty` | Log format: `pretty` for readable single-line text (colorized in a terminal), or `json` for collectors such as Loki or ELK |

> [!TIP]
> View logs with `docker compose logs -f mintodo`. Each API request emits one line (method, path, status code, duration, user ID, client IP, and failure reason) with a request ID returned in the `X-Request-Id` response header; a valid incoming `X-Request-Id` from the reverse proxy is reused to correlate proxy and app logs. Sensitive query parameters such as tokens are redacted automatically.

To match a host user account, put the output of `id -u` and `id -g` into `.env`. When changing the runtime UID/GID on an existing named volume, stop the main service and any enabled backup service first, then update volume ownership. For fresh deployments using custom IDs, run this step before the first start as well. The example below uses `1001:1001`; replace it with your configured values after ensuring the image has been pulled via `docker compose pull` or built via `docker compose build`.

```bash
docker compose run --rm --no-deps --user root mintodo chown -R 1001:1001 /data
docker compose up -d
```

### 2. Configure an HTTPS Reverse Proxy

Use [`deploy/nginx.conf.example`](../deploy/nginx.conf.example) as a reference to proxy the entire **root path** of a dedicated domain or subdomain (including `/api` and `/mcp`) to `127.0.0.1:8788`, ensuring that:

- If `HOST_PORT` is changed, all upstream ports in the proxy config match that value.
- The original `Host` header is preserved (e.g., `proxy_set_header Host $http_host;` in Nginx) and spoofed client `X-Forwarded-Host` headers are cleared.
- `X-Forwarded-Proto` is set to `https` (e.g., `proxy_set_header X-Forwarded-Proto $scheme;`).
- Proxy buffering is disabled for the real-time sync SSE endpoint `/api/events` (`proxy_buffering off;`) with an extended read timeout.
- If the proxy enforces a body size limit, raise the limit on `/api/account/import-zip` to `96m`. The example config scopes this higher limit strictly to the backup import endpoints.

> [!NOTE]
> When accessed through the HTTPS domain, **Settings → App Connections** automatically displays the public MCP endpoint URL (`https://<your-domain>/mcp`).

### 3. Initialize the Administrator Account

Open the site over HTTPS for the first time and create the initial administrator account. TOTP two-step verification and passkey setup during onboarding can both be skipped.

### 4. Configure Sign-in and Security

- Manage passwords, two-step verification, and passkeys under **Settings → Account & Security**. Once TOTP is enabled, password sign-ins require an authenticator code or a one-time backup code. Devices remembered before enabling TOTP must complete a full sign-in on their next refresh and can then be remembered again. Passkeys sign in directly.
- Passkeys are bound to the origin where they were registered (HTTPS in production, `localhost` during development). When migrating domains, sign in with your password first and add a passkey under the new domain.
- Recovery keys are disabled by default and can be added manually in security settings. Once saved and confirmed, a recovery key takes effect immediately and can restore full account access. Upgrading disables legacy auto-generated keys—add a new one if needed. Resetting a password via account recovery on the sign-in screen invalidates existing sessions, passkeys, TOTP credentials, and external connections, while the recovery key itself remains usable.
- Back up `TOTP_ENCRYPTION_KEY` separately from the database. Load the original key when migrating or restoring SQLite; otherwise existing authenticator apps will fail verification (valid backup codes, passkeys, and recovery keys still work).

> [!IMPORTANT]
> - When public registration is disabled, generate activation codes for specific usernames under **Settings → Admin → Add user**. The Admin panel can also disable, re-enable, or delete existing users.
> - Accounts, devices, and application tokens are independent from MintNotes. Task data, backups, and browser caches store readable content—keep data volumes and remembered devices limited to trusted users.

## Build the Image Locally from Source

To build the Docker image from the local source tree instead of pulling the prebuilt image from Docker Hub, comment out `image: gouou7/mintodo:latest` and uncomment `build: .` in [`compose.yaml`](../compose.yaml), then run:

```bash
docker compose up --build -d
```

If scheduled backups are also enabled, switch `compose.backup.yaml` to `build: .` as well and run `docker compose -f compose.yaml -f compose.backup.yaml up --build -d`.

## Run Locally with pnpm

To run MinTODO directly without Docker, install Node.js `>=24.10 <25` (24 LTS) and `pnpm`:

```bash
pnpm install
pnpm build
pnpm start
```

Open `http://localhost:8788` once started. For production use, still place an HTTPS reverse proxy in front and configure the required environment variables (such as `TOTP_ENCRYPTION_KEY` and `VAPID_SUBJECT`).

## Backups, Recovery, and Upgrades

The database, sessions, push keys, and delivery records are persisted in the `mintodo-data` volume. By default, the server retains the most recent 500 revisions for incremental sync and deduplication, plus any non-expired records in Trash. Clients whose sync cursor predates the pruning watermark automatically fall back to a full snapshot.

### Manual Online Backup

Online backups use the SQLite backup API to produce a consistent snapshot and verify its integrity (the destination path must not exist yet):

```bash
docker compose exec mintodo node server/backup.ts /tmp/mintodo-backup.sqlite
docker compose cp mintodo:/tmp/mintodo-backup.sqlite ./mintodo-backup.sqlite
```

### Optional Scheduled Backups

The default deployment runs only MinTODO. To enable scheduled backups, save the following as `compose.backup.yaml` in the repository root and use it alongside `compose.yaml`:

```yaml
services:
  backup:
    image: gouou7/mintodo:latest
    # build: .
    user: "${PUID:-1000}:${PGID:-1000}"
    init: true
    restart: unless-stopped
    depends_on:
      mintodo:
        condition: service_healthy
    environment:
      DB_PATH: /data/mintodo.sqlite
      BACKUP_KEEP: ${BACKUP_KEEP:-14}
      BACKUP_INTERVAL_SECONDS: ${BACKUP_INTERVAL_SECONDS:-86400}
      LOG_LEVEL: ${LOG_LEVEL:-info}
      LOG_FORMAT: ${LOG_FORMAT:-pretty}
    volumes:
      - mintodo-data:/data:ro
      - mintodo-backups:/backups
    command:
      - sh
      - -c
      - |
        while true; do
          file="/backups/mintodo-$$(date -u +%Y%m%dT%H%M%SZ).sqlite"
          if node server/backup.ts "$$file"; then
            ls -1t /backups/mintodo-*.sqlite | tail -n +$$((BACKUP_KEEP + 1)) | xargs -r rm -f
          fi
          sleep "$$BACKUP_INTERVAL_SECONDS"
        done
volumes:
  mintodo-backups:
```

This uses the prebuilt Docker Hub image by default. If your main service builds from source, comment out `image` and uncomment `build: .` here as well. Before starting the backup service for the first time, prepare the image and backup volume (replace `pull` with `build` when building locally, and replace `1000:1000` with your custom UID/GID if configured). When changing UID/GID on an existing backup container, stop it first and apply the same ownership update to the backup volume.

```bash
docker compose -f compose.yaml -f compose.backup.yaml pull
docker compose -f compose.yaml -f compose.backup.yaml run --rm --no-deps --user root backup chown -R 1000:1000 /backups
docker compose -f compose.yaml -f compose.backup.yaml up -d
docker compose -f compose.yaml -f compose.backup.yaml logs backup
```

The backup container waits for the main service to report healthy and then runs a backup immediately. Snapshots are stored in the `mintodo-backups` volume; `backup completed` in the logs confirms the integrity check passed. Keep the same Compose project name to reuse the volume across upgrades.

| Optional `.env` Variable | Default | Description |
| --- | --- | --- |
| `BACKUP_KEEP` | `14` | Number of latest snapshots to keep after each successful backup (positive integer) |
| `BACKUP_INTERVAL_SECONDS` | `86400` | Seconds to wait after each backup attempt completes (positive integer) |

List snapshots with `docker compose -f compose.yaml -f compose.backup.yaml exec backup ls -1t /backups`, then copy one to the host (replace `<filename>`):

```bash
docker compose -f compose.yaml -f compose.backup.yaml cp 'backup:/backups/<filename>' ./mintodo-backup.sqlite
```

### Restore from Backup

Stop the service while keeping the original volume intact, then import the backup into a fresh empty volume to avoid conflicts with old WAL files. The example below uses a separate Compose project name to create a clean volume. If you use a custom UID/GID, run the ownership command above with `-p mintodo-restored` before importing.

```bash
docker compose stop mintodo
docker compose -p mintodo-restored pull
docker compose -p mintodo-restored run --rm --no-deps -T mintodo sh -c 'cat > /data/mintodo.sqlite' < mintodo-backup.sqlite
docker compose -p mintodo-restored up -d
```

### Upgrading

Back up your data before upgrading, then pull the latest image and restart. Database migrations run automatically inside a transaction at startup; older binaries refuse to open a migrated database.

```bash
docker compose pull
docker compose up -d
```

When building locally from source, use `docker compose up --build -d`. If scheduled backups are enabled, include `-f compose.yaml -f compose.backup.yaml` so the backup container updates together with the main service.

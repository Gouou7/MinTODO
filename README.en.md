<div align="center">
  <img src="public/icon_freeform.svg" alt="MinTODO" width="96" height="96" />
  <h1>MinTODO</h1>
  <p><strong>Self-hosted to-do app with a lightweight PWA client, offline sync, Web Push notifications, multi-user support, and MCP integration.</strong></p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-00C387?style=flat-square" alt="License: AGPL-3.0" /></a>
    <a href="https://hub.docker.com/r/gouou7/mintodo"><img src="https://img.shields.io/docker/v/gouou7/mintodo?style=flat-square&logo=docker&logoColor=white&label=Docker&color=2496ED" alt="Docker Hub" /></a>
    <a href="package.json"><img src="https://img.shields.io/badge/Node.js-24%20LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24 LTS" /></a>
    <a href="docs/mcp.en.md"><img src="https://img.shields.io/badge/MCP-Streamable%20HTTP-0F766E?style=flat-square" alt="MCP Streamable HTTP" /></a>
  </p>

  <p>
    <a href="README.md">简体中文</a> · <strong>English</strong>
  </p>

  <p>
    <a href="#features">Features</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#security-notes">Security Notes</a> ·
    <a href="#documentation">Documentation</a> ·
    <a href="https://github.com/Gouou7/MinTODO/issues">Issues</a>
  </p>
</div>

MinTODO runs as a single-process Node.js server using built-in SQLite storage, with no external database or extra services required. Desktop and mobile devices can access and edit tasks offline via a browser or lightweight PWA—organizing work with lists, sections, nested subtasks, and recurring schedules—then sync incrementally and receive due-date reminders via Web Push once back online.

## Features

- **MCP: Let AI Agents Manage Your Tasks!**: Exposes a built-in Streamable HTTP MCP endpoint with scoped (`read-only`, `read/write without delete`, or `full read/write`), expiring Bearer application tokens so AI agents can safely read and update your tasks. See the [MCP Guide](docs/mcp.en.md).
- **Passkeys & TOTP 2FA**: Supports sign-in with passkeys or password + TOTP two-step verification (including one-time backup codes), paired with optional account recovery keys.
- **Multi-User Support**: Isolated workspaces per user with administrator activation codes or optional public registration, remembered devices, and fast account switching.
- **Import & Export**: Export as ZIP (including image attachments), JSON, or Markdown, and import ZIP or JSON backups in merge or replace mode for easy backups and migration.

## Quick Start

For production deployments, **Docker Engine + Docker Compose v2** behind an **HTTPS reverse proxy** (such as Nginx or Caddy) is recommended.

### 1. Start the Service

`compose.yaml` pulls the multi-platform Docker Hub image `gouou7/mintodo:latest` by default (`linux/amd64` and `linux/arm64`; you can pin a specific release tag if preferred):

```bash
cp .env.en.example .env
docker compose up -d
curl http://127.0.0.1:8788/api/health
```

The health check should return `{"ok":true}`.

> [!NOTE]
> - Default values in `.env` work out of the box with a standard HTTPS reverse proxy (a Chinese-commented template is available in [`.env.example`](.env.example)). Set `TOTP_ENCRYPTION_KEY` before enabling TOTP two-step verification, and set a real `VAPID_SUBJECT` email before using Web Push.
> - On Linux hosts, if you customize `PUID` and `PGID`, follow the [Deployment Guide](docs/deployment.en.md) to update data volume permissions.
> - The container binds only to `127.0.0.1:8788` (configurable via `HOST_PORT`). Do not expose the plain HTTP port directly to the public internet.

### 2. Configure an HTTPS Reverse Proxy

Use [`deploy/nginx.conf.example`](deploy/nginx.conf.example) as a reference to configure TLS certificates and forward the root path (including `/api` and `/mcp`) to `127.0.0.1:8788`. Make sure proxy buffering is disabled for `/api/events` so real-time sync updates stream properly, and raise the request body limit for `/api/account/import-zip` to `96m`.

### 3. Initialize the Administrator Account

Visit the site over HTTPS for the first time; the first account created automatically becomes the administrator. TOTP two-step verification and passkey setup during onboarding can be skipped. Recovery keys are disabled by default—consider enabling one under **Settings → Account & Security** and storing it offline.

To build the image locally from source, run directly with `pnpm`, inspect environment variables, configure optional scheduled backups, restore, or upgrade, see the [Deployment Guide](docs/deployment.en.md). For everyday workflows and shortcuts, see the [Usage Guide](docs/usage.en.md). For AI agent setup and tool parameters, see the [MCP Guide](docs/mcp.en.md).

## Security Notes

- **Data storage and device trust**: Task data, exported backups, and browser caches store readable content (not end-to-end encrypted). Keep the data volume and remembered devices limited to trusted users.
- **Protect your recovery key and `TOTP_ENCRYPTION_KEY`**: Back up `TOTP_ENCRYPTION_KEY` separately from the database and reuse the original key when migrating or restoring. Resetting a password with a recovery key invalidates existing sessions, passkeys, TOTP credentials, and app connections. See [Deployment Guide · Configure Sign-in and Security](docs/deployment.en.md#4-configure-sign-in-and-security).
- **Grant application tokens carefully**: MCP token plaintext is shown only once at creation. Issue tokens with least privilege and revoke unused ones promptly under **Settings → App Connections**.
- **Sign out vs. offline cache**: Signing out or clearing site data deletes unsynced local changes and pending image uploads on that device. Connect and finish syncing first.

## Tech Stack

| Layer | Technologies |
| --- | --- |
| Client | React 19, TypeScript, Vite 7, Tailwind CSS 4, shadcn/ui (Radix UI + Base UI), Dexie (IndexedDB), PWA |
| Server | Fastify 5, Node.js 24 built-in SQLite (`node:sqlite`), `web-push`, `@modelcontextprotocol/sdk` |
| Runtime | Single non-root container (Node.js 24 LTS); modern browser (IndexedDB + Service Worker) |

## Documentation

| Document | Description |
| --- | --- |
| [Deployment Guide](docs/deployment.en.md) | Docker Compose and pnpm deployment, environment variables, reverse proxy, scheduled backups, recovery, and upgrades |
| [Usage Guide](docs/usage.en.md) | Task organization, shortcuts, drag-and-drop sorting, recurrence rules, image attachments, backups, and push notifications |
| [MCP Guide](docs/mcp.en.md) | Streamable HTTP endpoint, permission levels, Codex setup, connection diagnostics, and tool parameters |
| [Changelog](CHANGELOG.md) | Release history (Chinese) |

## FAQ

<details>
<summary>How do I switch accounts?</summary>

Click **Switch account** at the bottom of the sidebar, or select a remembered account on the sign-in screen to switch quickly. You can also sign in to another account.

</details>

<details>
<summary>What if I forget my password or lose my 2FA device?</summary>

You can sign in with a saved one-time backup code or a bound passkey. If you forget your password and cannot sign in, use your recovery key via the account recovery flow on the sign-in screen to reset your password; existing sessions, passkeys, TOTP credentials, and app connections will be invalidated.

</details>

<details>
<summary>What are the image attachment limits, and how do I back up or migrate everything?</summary>

Only compressed WebP, PNG, or JPEG images are stored: up to 3 MiB per image, 20 images per task, and 1,000 images / 64 MiB per account. Images added offline upload automatically the next time you open the app while online. Only ZIP backups include images—export or import ZIP files under **Settings → General → Data & Cleanup**.

</details>

<details>
<summary>How do I enable push reminders on iPhone / iPad?</summary>

In Safari, use **Add to Home Screen** first, then open MinTODO from the Home Screen icon and enable notifications under **Settings → General → Push Reminders**. Delivery requires both the server and the device to be online, and actual timing depends on the OS push service.

</details>

<details>
<summary>Can deleted tasks or lists be recovered?</summary>

Yes, under **Settings → Trash**. Items are kept for 30 days by default, and retention can be changed to 7 days, 365 days, forever, or off (when turned off, deletions are permanent immediately).

</details>

## License & Acknowledgments

MinTODO is open-source under the [GNU Affero General Public License v3.0](LICENSE).

Built with thanks to [Fastify](https://fastify.dev/) (MIT), [React](https://react.dev/) (MIT), [Dexie.js](https://dexie.org/) (Apache-2.0), [shadcn/ui](https://ui.shadcn.com/) (MIT), [Lucide React](https://lucide.dev/) (ISC), and the [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) (MIT).

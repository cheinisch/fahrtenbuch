# Fahrtenbuch

[![Release](https://img.shields.io/github/v/release/cheinisch/fahrtenbuch?label=release&sort=semver)](https://github.com/cheinisch/fahrtenbuch/releases/latest)
[![Release date](https://img.shields.io/github/release-date/cheinisch/fahrtenbuch?label=released)](https://github.com/cheinisch/fahrtenbuch/releases/latest)
[![License](https://img.shields.io/github/license/cheinisch/fahrtenbuch)](LICENSE)

[![Release image](https://github.com/cheinisch/fahrtenbuch/actions/workflows/build-release-image.yml/badge.svg)](https://github.com/cheinisch/fahrtenbuch/actions/workflows/build-release-image.yml)
[![Dev image](https://github.com/cheinisch/fahrtenbuch/actions/workflows/build-dev-image.yml/badge.svg)](https://github.com/cheinisch/fahrtenbuch/actions/workflows/build-dev-image.yml)

A self-hosted vehicle trip log with a web dashboard, GPS trip tracking, odometer readings, vehicle management, and mileage statistics.

The application combines a **React** frontend, a **Node.js** backend, **PostgreSQL**, and background processing with **Redis**. It can be deployed with Docker Compose.

## Screenshots

![Dashboard with trip list, filters and recorded routes on the map](docs/dashboard.png)
*Dashboard: filterable trip list and recorded routes on the map, colored by trip type.*

| Vehicles | Statistics |
| --- | --- |
| [![Vehicle overview with odometer, financing and sharing options](docs/my_car.png)](docs/my_car.png) | [![Monthly report comparing recorded trips with odometer readings](docs/statistics.png)](docs/statistics.png) |
| *Vehicles: odometer, financing, sharing and ownership transfer.* | *Statistics: monthly report comparing trips with odometer readings.* |

## Features

- **Trip management:** Review recorded trips, inspect routes on a map, assign categories, filter trips, and edit trip details.
- **GPS routes:** Display recorded routes using OpenStreetMap-based maps, with optional Protomaps support.
- **Odometer readings:** Record mileage readings with dates and optional exact reading times; review the reading history.
- **Mileage statistics:** Compare odometer changes with recorded trips and examine monthly mileage trends.
- **Vehicle costs (preview, `:dev` image only):** Record fuel and charging stops and other costs (insurance, tax, maintenance, parking …); see average consumption, cost per km and the cost share per trip type for the logbook method. Existing data can be imported from CSV, including Spritmonitor exports.
- **Leasing and financing:** Track contractual mileage allowances, estimate end-of-contract mileage, and optionally calculate excess-mileage charges or under-mileage reimbursements.
- **Multiple vehicles and users:** Manage vehicles, access permissions, and user-specific settings.
- **Personal map colors:** Configure optional route colors for private, business, commuting, and unclassified trips.
- **Responsive dashboard:** Switch between the map and trip list on smaller screens.
- **Data protection and history:** Support trip audit history and controlled vehicle sharing.
- **Multilingual interface:** Available in 12 languages – the same languages as the Android app. See [Languages & translations](#languages--translations) below.
- **Authentication:** Account-based access with passwords, TOTP two-factor authentication, passkeys, and optional sign-in with a linked Google or Microsoft account.

Some capabilities depend on the configured deployment and connected clients.

## Languages & translations

Fahrtenbuch currently includes the following languages:

- 🇩🇪 German (`de`)
- 🇬🇧 English (`en`)
- 🇩🇰 Danish (`da`)
- 🇪🇸 Spanish (`es`)
- 🇫🇮 Finnish (`fi`)
- 🇫🇷 French (`fr`)
- 🇮🇹 Italian (`it`)
- 🇳🇴 Norwegian – Bokmål (`nb`)
- 🇳🇱 Dutch (`nl`)
- 🇵🇱 Polish (`pl`)
- 🇵🇹 Portuguese (`pt`)
- 🇸🇪 Swedish (`sv`)

Contributions are very welcome. If you would like to add another language, improve an existing translation, or report wording that sounds incorrect or unnatural, please open an issue or submit a pull request. Feedback from native speakers is especially appreciated and helps make the translations more accurate and natural.

## Requirements

- Docker and Docker Compose for the recommended deployment
- An accessible hostname and HTTPS reverse proxy for internet-facing installations
- **Node.js 22 or newer** for local development

## Quick start with Docker Compose

Clone the repository and create your configuration file:

```bash
git clone https://github.com/cheinisch/fahrtenbuch.git
cd fahrtenbuch
cp .env.example .env
```

Edit `.env` before starting the application. At minimum, configure:

- `POSTGRES_PASSWORD` — a strong database password
- `JWT_SECRET` — a long, randomly generated signing secret
- `TOTP_ENCRYPTION_KEY` — a separate strong encryption secret
- `DEFAULT_ADMIN_USERNAME`, `DEFAULT_ADMIN_EMAIL`, and `DEFAULT_ADMIN_PASSWORD` — initial administrator credentials
- `PUBLIC_BASE_URL`, `CORS_ORIGIN`, `WEBAUTHN_RP_ID`, and `WEBAUTHN_ORIGIN` — values matching your public hostname and HTTPS origin
- `IMAGE_TAG` — the container image tag to deploy (defaults to `latest` in the Compose file)

Docker Compose automatically creates the required named volumes on first startup, including the PostgreSQL data, OSM tile cache, and backups volumes. Existing volumes with the same names are reused, so no manual `docker volume create` commands are necessary.

### Running under a subpath

The server can be served from a subpath such as `https://example.com/fahrtenbuch`. Put the path into `PUBLIC_BASE_URL` (or set `BASE_PATH=/fahrtenbuch` explicitly). The server injects a matching `<base href>` into the web app, and the reverse proxy may forward the path with or without stripping the prefix. Several instances under one domain keep separate logins, because the browser storage keys include the subpath. `WEBAUTHN_ORIGIN` stays the plain origin without the path.

`DEMO_STATUS_URL` is only for the public demo (demo.fahrtenbuch.app): a path such as `/api/session/<id>` on the same origin. The web app then shows a countdown with a one-time extension button, served by the demo spawner.

`DEMO_EXPIRES_AT` (ISO date or Unix seconds) sets a fixed expiry time for an instance; the web app counts down to it, even without a spawner.

> **Data safety:** `docker compose down` keeps the volumes, but `docker compose down -v` removes Compose-managed volumes and can permanently delete database and backup data. Back up your data before removing volumes.

Start the services:

```bash
docker compose up -d
docker compose ps
```

The application listens on port **3000** by default. Open `http://localhost:3000` for local access, or use your configured HTTPS hostname when deployed behind a reverse proxy.

> **Security:** Change all example secrets and administrator credentials before exposing the service to the internet. Use HTTPS and restrict access to administrative services such as Redis Insight.

### Optional: disable TOTP or passkeys

Set `TOTP_ENABLED=false` and/or `PASSKEYS_ENABLED=false` in `.env` to switch these methods off for the whole instance. They can then neither be set up nor used; the login page hides the passkey button. With TOTP disabled, users who had set it up sign in without a code, so only do this deliberately. Stored secrets and passkeys are kept and work again after re-enabling.

### Optional: sign-in with Google or Microsoft

Users can link a Google and/or Microsoft account in their profile settings (*Security → Linked accounts*) and then use it to sign in. Only existing users can link an account — nobody can create an account this way. If two-factor authentication is enabled for a user, the TOTP code is still required.

A provider is enabled as soon as its client ID and secret are set in `.env`. Register an OAuth/OpenID Connect web application with each provider and use this redirect URI:

```
<PUBLIC_BASE_URL>/api/v1/auth/oauth/google/callback
<PUBLIC_BASE_URL>/api/v1/auth/oauth/microsoft/callback
```

- **Google:** Google Cloud Console → *APIs & Services → Credentials → Create OAuth client ID* (type *Web application*). Scopes: `openid`, `email`, `profile`. Set `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`.
- **Microsoft:** Microsoft Entra admin center → *App registrations → New registration*, platform *Web*, then create a client secret under *Certificates & secrets*. Set `MICROSOFT_OAUTH_CLIENT_ID`, `MICROSOFT_OAUTH_CLIENT_SECRET` and, optionally, `MICROSOFT_OAUTH_TENANT` (`common` = work and personal accounts, `organizations`, `consumers`, or a tenant ID to allow only your organization).

The Android app can use the same providers: after entering the server address it starts the sign-in in a browser tab and the server redirects back to the app (`fahrtenbuch://oauth/callback`; configurable via `OAUTH_APP_REDIRECT_URIS`). No extra setup at Google or Microsoft is needed for this.

Restart the containers after changing these values.

## MCP access for AI clients (optional)

The server offers a [Model Context Protocol](https://modelcontextprotocol.io) endpoint (Streamable HTTP) at `<PUBLIC_BASE_URL>/mcp`. It is off by default.

1. Enable **MCP access** in the administration.
2. Each user creates a token in the profile tab **API tokens**. It is shown once; only a hash is stored.
3. Configure the client with the header `Authorization: Bearer fbtk_…`, for example:

```bash
claude mcp add --transport http fahrtenbuch https://fahrtenbuch.example.de/mcp --header "Authorization: Bearer fbtk_…"
```

Tools are read-only for now: `list_vehicles`, `list_trips`, `get_statistics`. Coordinates and GPS points are not returned, but addresses, trip purposes, contacts and license plates are – they are sent to the provider of the AI client.

Optional restrictions in `.env` (apply to `/mcp` only, see `.env.example`):

- `MCP_ALLOWED_NETWORKS` – addresses/CIDR that may connect
- `MCP_BLOCKED_NETWORKS` – always denied; also matched against the direct peer, e.g. to lock out a tunnel such as Pangolin/Newt
- `TRUSTED_PROXIES` – proxies whose `X-Forwarded-For` is honoured; without it, forwarded requests are rejected as soon as an allow list applies

Depending on your Docker network setup the container may see the Docker gateway instead of the real peer. The administration shows which address the server sees.

## Updating

Pull the selected image tag and recreate the services:

```bash
docker compose pull
docker compose up -d
```

Keep the database and backup volumes intact. Back up your data before upgrading, especially when database migrations are involved:

```bash
docker exec fahrtenbuch-app fahrtenbuch backup --label before-update
```

## Backup and restore

The app container includes a command line tool for full database backups (`pg_dump`, custom format). A backup contains all data – users, vehicles, trips, GPS points, settings – plus the migration state, and can be restored 1:1.

```bash
# Create a backup in the backups volume (/data/backups)
docker exec fahrtenbuch-app fahrtenbuch backup
docker exec fahrtenbuch-app fahrtenbuch backup --label before-update

# List backups
docker exec fahrtenbuch-app fahrtenbuch backups

# Restore (replaces ALL data, asks for confirmation)
docker exec -it fahrtenbuch-app fahrtenbuch restore latest
docker exec -it fahrtenbuch-app fahrtenbuch restore fahrtenbuch-db-2026-10-29T10-46-06Z.dump

# Stream to / from the host, e.g. for an off-site backup or a move to another server
docker exec fahrtenbuch-app fahrtenbuch backup --stdout > fahrtenbuch.dump
docker exec -i fahrtenbuch-app fahrtenbuch restore - --yes < fahrtenbuch.dump

# Afterwards
docker compose restart app worker
```

- Before restoring, the current state is backed up automatically (`…-vor-restore.dump`); skip this with `--no-safety-backup`.
- The restore runs in a single transaction: if anything fails, the database stays unchanged.
- Backups from an older version are migrated to the current schema right after the restore. Backups from a newer version are refused (update the image first, or force with `--force`).
- Without a terminal (cron, scripts) `restore` needs `--yes`.
- Backup files are only readable by the container user. Copy them off the server regularly, e.g. `docker cp fahrtenbuch-app:/data/backups ./backups` or with the `--stdout` variant in a cron job.
- Redis only holds the job queue and is not part of the backup.

## Local development

Install dependencies and run the backend and frontend development servers:

```bash
npm ci
npm run dev
```

A configured PostgreSQL instance and the environment variables required by the backend are still needed. For a production frontend build:

```bash
npm run build
```

Other available scripts include `npm run lint` and `npm test`.

## Repository structure

| Path | Purpose |
| --- | --- |
| `frontend/` | React user interface |
| `backend/` | API, business logic, database migrations, and background jobs |
| `shared/` | Shared workspace code |
| `api/openapi.yml` | API specification |
| `docker-compose.yml` | Docker Compose deployment |
| `.env.example` | Example environment configuration |
| `PROTOMAPS.md` | Protomaps setup information |
| `README_API.md` | Additional API documentation |
| `INTEGRATION.md` | Integration notes |

## API documentation

The complete [OpenAPI specification (YAML)](api/openapi.yml) documents the API endpoints, request and response schemas, and authentication requirements. For a guided introduction, see the [English API documentation](README_API.md). The optional Swagger interface can be enabled with `SHOW_API_UI=true`; when enabled, it is available at `/api` and `/api/docs`.

## Support

Fahrtenbuch is free and open source. If it helps you and you'd like to give something back, you can support the project on Ko-fi – it goes toward hosting, domains and new features.

[![Ko-fi](https://img.shields.io/badge/Ko--fi-Support-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/cheinisch)

## License

This project is licensed under **AGPL-3.0-only**, as declared in `package.json`.

# DataChat

[![CI](https://github.com/Fxuing/datachat/actions/workflows/ci.yml/badge.svg)](https://github.com/Fxuing/datachat/actions/workflows/ci.yml)
[![Docker](https://github.com/Fxuing/datachat/actions/workflows/docker.yml/badge.svg)](https://github.com/Fxuing/datachat/actions/workflows/docker.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.9-339933.svg)](package.json)

English | [简体中文](README_CN.md)

An open-source conversational data analysis platform (ChatBI) for teams: query **MySQL / PostgreSQL** or any custom plugin datasource in natural language, or upload **Excel / CSV** files for ad-hoc and reusable analysis—automatically generating read-only SQL, interactive charts, personal dashboards, and shareable analysis reports.

---

## Screenshots

![DataChat Conversational Analysis and Charts](docs/images/chat-analysis.png)

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/images/login.png" alt="Login Page" />
      <br />
      <sub><b>Login</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/images/file-analysis.png" alt="Excel / CSV File Analysis" />
      <br />
      <sub><b>Ad-Hoc Excel / CSV Analysis</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/images/datasources.png" alt="Datasource Management" />
      <br />
      <sub><b>Datasources & Read-Only Governance</b></sub>
    </td>
  </tr>
</table>

---

## Key Features

- **Dual-Layer Read-Only NL2SQL Chat**: Powered by the Pi Agent runtime, exploring schemas and generating queries via `db_schema` / `db_query` / `db_explain`, enforced by both an AST guard and an executor-level read-only guard that block any write operations or dangerous functions.
- **Ad-Hoc & Reusable Excel / CSV Datasets**: Drag and drop `.xlsx` / `.csv` files directly in a new chat (with automatic encoding detection, header row adjustment, and multi-table `JOIN` appending), and save them with one click as personal reusable datasets for future conversations.
- **Lightweight Semantic Layer & Feedback Flywheel**: Maintain per-datasource business metric definitions (formulas, synonyms, default filters), standard table joins, and a **validated Few-Shot SQL example library**. Review thumbs-up/down Q&A feedback and historical SQL in the admin console, correct and promote them into Few-Shot examples or metrics with one click, and automatically recall and inject relevant context per turn with row-level data scope filtering.
- **Personal Dashboards & Sharing**: Pin any conversation chart to a personal dashboard, switch freely between 1- and 2-column layouts, reorder and rename cards, inspect/edit the underlying read-only SQL (re-rendered immediately after passing the guard), trigger one-click manual refreshes or **Cron-scheduled auto-refreshes** (strictly executed under the owner's latest permissions and row-level data scope), and generate read-only public share links without leaking SQL (protected by row-level data scope gates).
- **Pluggable Datasource Ecosystem (`@datachat/datasource-sdk`)**: Ships with built-in MySQL / PostgreSQL drivers and a standard driver plugin protocol with a conformance test suite; supports **offline hot-uploading `.mjs` / `.zip` / `.tgz` driver packages** via the admin console (zero restart required), or explicit loading via the `DATASOURCE_PLUGINS` environment variable.
- **Interactive Visualization & Report Sharing**: ECharts visualizations support client-side switching between bar, line, area, and pie charts without calling an LLM, detail table toggling and column sorting, **clicking data points or table rows to prefill drill-down follow-up questions**, PNG/CSV/Excel export, Mermaid diagrams, conversation Markdown export, editing/resending historical messages, and online editing and public sharing of analysis reports.
- **Enterprise Permissions & Governance**: RBAC feature permissions and datasource access grants, department tree and row-level data filtering (including snapshot authorization for historical results), full query and admin audit logs, runtime metrics, data retention cleanup, and one-click backup/restore.
- **Extensible AI Ecosystem**: Dynamic multi-model provider management (OpenAI-compatible / Anthropic Messages), global and datasource-scoped Skills, MCP tool integration (`stdio` / `http`), cross-session user memory, and Cron scheduled tasks.

---

## Tech Stack & Project Structure

- **Backend**: Node.js ≥ 22.9, Fastify, SQLite (Drizzle ORM), Pi Coding Agent SDK
- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS, TanStack Query, ECharts, Mermaid
- **Package Management**: pnpm Monorepo

```text
├── apps/
│   ├── server/          # Fastify API, Agent runtime, SQL guard/executor, Drizzle migrations
│   └── web/             # React 19 + Vite frontend application
├── packages/
│   ├── datasource-sdk/  # Standard multi-datasource driver plugin protocol (@datachat/datasource-sdk)
│   └── shared/          # Shared TypeScript types and Zod validation contracts
├── examples/
│   ├── driver-clickhouse/  # Zero-dependency ClickHouse HTTP reference plugin (ready for offline admin upload)
│   └── driver-trino/       # Zero-dependency Trino HTTP reference plugin (ready for offline admin upload)
├── agent/               # System prompts and built-in analysis/SQL dialect skill templates
├── evals/nl2sql/        # NL2SQL golden benchmark set and evaluator
├── deploy/              # Dockerfiles, Nginx config, Demo seed scripts, and env templates
└── docs/                # Operations guide, plugin dev guide, code standards, and subsystem references
```

---

## Quick Start

### 1. Pre-built Docker Images (Recommended — No Clone Required)

Official multi-arch images for `linux/amd64` and `linux/arm64` are published and ready to pull:

| Registry | Server Image | Web Image | Sandbox Image (Optional) |
| --- | --- | --- | --- |
| **Docker Hub (Default)** | `fxuing/datachat-server:latest` | `fxuing/datachat-web:latest` | `fxuing/datachat-sandbox:latest` |
| **GitHub Container Registry** | `ghcr.io/fxuing/datachat-server:latest` | `ghcr.io/fxuing/datachat-web:latest` | `ghcr.io/fxuing/datachat-sandbox:latest` |

```bash
mkdir datachat && cd datachat
curl -fsSLO https://raw.githubusercontent.com/Fxuing/datachat/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/Fxuing/datachat/main/deploy/env.example -o .env

# 1. Edit .env: set APP_SECRET (>=32 chars, e.g. `openssl rand -hex 32`) and ADMIN_PASSWORD (>=8 chars)
#    To use GHCR instead of Docker Hub, set IMAGE_PREFIX=ghcr.io/fxuing/
#    To enable the isolated Python code-analysis / skill-script sandbox, set in .env:
#      COMPOSE_PROFILES=sandbox
#      CODE_ANALYSIS_ENABLED=true   # optionally set SKILL_SCRIPTS_ENABLED=true as well
# 2. Start services (mapped to http://localhost:5173 by default)
docker compose up -d
```

Open `http://localhost:5173` in your browser and sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`. To upgrade later, run `docker compose pull && docker compose up -d` (data is persisted in the `datachat-data` volume).

For the full environment variable reference, offline image loading, backup/restore, and building from source (`docker compose up -d --build`), see the [Deployment, Configuration & Operations Guide](docs/operations.md).

### 2. One-Command Demo Sandbox (Read-Only PostgreSQL + Semantic Layer + Sample Dashboard)

Ideal for trying out the end-to-end workflow in 1 minute (for local evaluation only):

```bash
git clone https://github.com/Fxuing/datachat.git && cd datachat

# Start Demo PostgreSQL + DataChat server & web (pulls pre-built images by default; add --build if source was modified)
docker compose -f docker-compose.demo.yml up -d

# Seed the sample datasource, 3 business metrics, 3 table joins, and 1 refreshable sample dashboard
docker compose -f docker-compose.demo.yml exec server node apps/server/dist/cli/seed-demo.js
```

Open `http://localhost:5173` and sign in with the default demo account `admin` / `datachat-demo`:
- Go directly to **Dashboards** and click **Refresh** in the top-right corner of a card to verify live read-only SQL re-execution.
- Add any OpenAI-compatible or Anthropic API key under **Settings → Model Providers** to start chatting directly against the seeded e-commerce demo database.

### 3. Local Development

**Prerequisites**: Node.js ≥ 22.9, pnpm 10 (`corepack enable`).

```bash
pnpm install
pnpm -r build
cp .env.example .env   # Set APP_SECRET (>=32 chars) and ADMIN_PASSWORD (>=8 chars)
pnpm dev
```

Default URLs: frontend at `http://localhost:5173`, backend API at `http://localhost:8080`.

---

## Datasource Driver Plugin Ecosystem

DataChat includes built-in support for **MySQL** and **PostgreSQL**, and supports non-intrusive extensions for other databases via the `@datachat/datasource-sdk` protocol (all plugin SQL is strictly validated by the core AST read-only guard):

| Driver | Type | Location / Notes |
| --- | --- | --- |
| **MySQL** | Built-in | Core support (read-only checks, `EXPLAIN`, row-level permissions) |
| **PostgreSQL** | Built-in | Core support (read-only checks, `EXPLAIN`, row-level permissions) |
| **ClickHouse** | Reference Plugin | [`examples/driver-clickhouse/`](examples/driver-clickhouse/) (zero-dependency HTTP `.mjs`, supports direct offline upload in admin) |
| **Trino** | Reference Plugin | [`examples/driver-trino/`](examples/driver-trino/) (zero-dependency HTTP `.mjs`, supports Hive/Iceberg federated queries) |

To build or integrate your own datasource driver (e.g., StarRocks, Doris, SQL Server, Oracle, DuckDB), see the [Datasource Driver Plugin Development Guide](docs/datasource-plugin-guide.md).

---

## Common Commands

```bash
pnpm dev                          # Start both server and web dev servers
pnpm verify                       # Full verification gate: lint + typecheck + server/SDK/shared tests + web tests + build
pnpm test                         # Run server, SDK, and shared unit tests (in-memory SQLite, no external DB required)
pnpm --filter @datachat/web test  # Run frontend component tests
pnpm demo:seed                    # Seed local SQLite with demo datasource, semantic layer, and sample dashboard
pnpm eval:nl2sql                  # Run NL2SQL golden benchmark suite (requires Docker or test DB)
pnpm ops:backup                   # Back up local SQLite, artifacts, sessions, and uploaded plugins
```

---

## Documentation

> Note: Detailed guides and internal subsystem architecture docs are currently written in Chinese.

- [Deployment, Configuration & Operations Guide](docs/operations.md): Full env var table, Docker deployment & CI releases, permissions & data scope, memory/scheduled tasks, backup/restore, NL2SQL evaluation
- [Open Platform Integration Guide](docs/open-platform-guide.md): API Keys, structured Q&A/report APIs, row-level identity passthrough, remote MCP Server, Webhook signature verification, and online docs at `/open-docs`
- [Datasource Driver Plugin Development Guide](docs/datasource-plugin-guide.md): `@datachat/datasource-sdk` protocol, conformance tests, offline upload, and env-var loading
- [Subsystem Design References](docs/subsystems/README.md): Module contracts for chat runtime, SQL & artifacts, auth & permissions, row-level data scope, chat UI, and more
- [Code Standards](docs/code-standards.md) · [Agent Entry](AGENTS.md) · [Lessons Learned](LESSONS.md)

---

## License

Released under the [MIT License](LICENSE).

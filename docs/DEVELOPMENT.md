# Development Guide

## Requirements

- Node.js 24.11 or later in the 24 line, or Node.js 26
- pnpm 9
- Docker with Compose, for the server and the integration tests

## Run from source

```sh
pnpm install
pnpm setup:env      # creates .env once; never overwrites it
pnpm infra:up       # PostgreSQL on 55432, Valkey on 56379, local access only
pnpm db:migrate
pnpm dev:api        # http://127.0.0.1:3000
pnpm admin create-organization --name Acme --owner-name Olga --owner-email olga@example.com
pnpm dev:worker     # http://127.0.0.1:3001, in a second terminal
```

The `dev` commands build and start once. Restart them after a change.

To run everything in containers: `docker compose up --build --detach --wait`.

## Endpoints

| Endpoint | Process | Meaning |
|---|---|---|
| `GET /health/live` | Both | The process is running |
| `GET /health/ready` | Both | PostgreSQL and Valkey answer. Returns 503 if either does not |
| `GET /v1/info` | API | API version |

[IDENTITY.md](IDENTITY.md) lists the endpoints for organizations, agents and sign-in, [REGISTRY.md](REGISTRY.md) those for finding agents, [ACCESS.md](ACCESS.md) those for grants and access decisions, [TASKS.md](TASKS.md) those for tasks, and [EVIDENCE.md](EVIDENCE.md) those for signed records.

Errors use [RFC 9457](https://www.rfc-editor.org/info/rfc9457) problem details with a `requestId` that also appears in the logs.

## Checks

| Command | What it does |
|---|---|
| `pnpm test:unit` | Fast tests, no Docker |
| `pnpm test:integration` | Starts its own PostgreSQL and Valkey containers |
| `pnpm check` | Everything except tests |

## Configuration

[.env.example](../.env.example) lists every setting. Invalid settings stop the process with a message that names them but never prints their values. Each process reads only its own database URL.

| Database role | Used by | Rights |
|---|---|---|
| `bothsigned_owner` | Migrations | Owns the tables |
| `bothsigned_app` | API | Limited to one organization per transaction |
| `bothsigned_worker` | Worker | Events, tasks, webhooks and records of all organizations. No access to developers, API keys or agent keys |

## Adding to the server

- **Endpoint:** declare who may call it with `@Public()`, `@AgentOnly()` or `@Allow(permission)`. Without one it refuses everyone. Describe it with `@Documented(summary, responseSchema)`, which feeds `/v1/openapi.json`. Validate input with `new Valid(schema)`.
- **Tenant data:** use `withOrganization(db, organizationId, tx => ...)`. Without it, queries return no rows.
- **Migration:** add the next numbered file in `apps/server/migrations`. Applied files must not change. There are no down migrations.
- **Event:** call `recordEvent` inside the transaction that makes the change. Handlers run at least once, but their database work commits once.

- **Evidence library:** the server's type checks and the process for built-in checks use the built version. Run `pnpm build` after a change in `packages/evidence`. To write the test vectors and the JSON Schema again: `UPDATE_VECTORS=1 pnpm vitest run --project unit packages/evidence`.

## Troubleshooting

| Problem | Solution |
|---|---|
| `run pnpm setup:env first` | Create `.env` as above |
| `password authentication failed` | `.env` was recreated after the database. `docker compose down --volumes` **deletes all local data**; then start again |
| `KEY_ENCRYPTION_KEY does not match` | `.env` was recreated after the database. Restore the old value, or delete the local data as above |
| `agents were already registered under` | `PUBLIC_URL` changed. Set it back to the address in the message |
| Settings are missing after an update | `.env` is never overwritten. Compare it with `.env.example` and add the new settings |
| Port already in use | Change the port in `.env`, and in the matching URLs |
| Integration tests cannot start | Check that Docker is running |
| Containers exit at once with code 0 and no logs | A full disk can leave empty files in the image. Free some space, then run `docker compose build --no-cache` |

## Stopping

`pnpm infra:down` stops the containers and keeps the data.

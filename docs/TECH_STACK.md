# Technology Stack

> Status: accepted. Exact versions are in `pnpm-lock.yaml`.

| Area | Choice | Why | License |
|---|---|---|---|
| Runtime | Node.js 24 and 26, both in CI | 26 is Active LTS; 24 has support to 2028-04 | MIT |
| Language | TypeScript 6.0, strict. TypeScript 7 waits for `typescript-eslint` support | Required by the brief | Apache-2.0 |
| Framework | NestJS 12.8 | Its modules fit a modular monolith, and the founder knows it | MIT |
| Monorepo | pnpm workspaces | Already installed; add a build orchestrator only if builds become slow | MIT |
| Database | PostgreSQL | Row-level security, transactions, search good enough for the first registry | PostgreSQL |
| Queries | Kysely 0.29 with SQL migrations | [ADR-0007](DECISIONS/0007-persistence.md) | MIT |
| Queue | BullMQ 6.9 | Mature and in the brief | MIT |
| Queue store | Valkey 9 | BSD-licensed; Redis 8 and later is not permissively licensed | BSD-3-Clause |
| Policy | Cedar 4.16 through WebAssembly | Runs in-process; validates policies against a schema | Apache-2.0 |
| Tokens and keys | `jose` 6.3 and `node:crypto` | No custom cryptography | MIT |
| Agent protocol | `@a2a-js/sdk` 1.3 | Official SDK | Apache-2.0 |
| Canonical JSON | `canonicalize` 5.1 | RFC 8785, for content hashes | Apache-2.0 |
| Key custody | `Signer` interface: encrypted local key, then OpenBao and cloud KMS | OpenBao is MPL-2.0; Vault's BSL does not suit bundling | n/a |
| Tests | Vitest, Supertest, Testcontainers | Integration tests run against real PostgreSQL and Valkey | MIT |
| Telemetry | OpenTelemetry, Pino | Vendor-neutral | Apache-2.0 / MIT |
| Dashboard | Next.js (Phase 10) | Preferred in the brief | MIT |
| Payments | `stripe` 23.4 (Phase 8) | Official SDK | MIT |

License entries for tools not covered in the [research notes](research/README.md) (Node.js, TypeScript, NestJS, pnpm, PostgreSQL, Vitest, Supertest, Testcontainers, OpenTelemetry, Pino, Next.js) are from general knowledge, apart from NestJS, which was read from npm. `pnpm licenses:check` now checks every production dependency.

## Considered and not chosen

| Option | Reason |
|---|---|
| Microservices | Adds distributed failure modes before there is any load to justify them |
| Kafka | An outbox plus BullMQ is enough at this stage |
| OpenFGA, SpiceDB | A second service to operate; may return if relationship-based access is needed |
| Prisma | Row-level security and append-only roles need close control of transactions and SQL |
| Elasticsearch | PostgreSQL search first; change only if measurements call for it |
| HashiCorp Vault, bundled | BSL 1.1 |

## To validate in Phase 1

1. NestJS 12 on Node 26, and Vitest with NestJS decorators.
2. BullMQ against Valkey 9. Fall back to Valkey 8, which its CI covers.
3. Row-level security with Kysely transactions and connection pooling.
4. BullMQ's PostgreSQL backend, which could remove Valkey from a minimal install.

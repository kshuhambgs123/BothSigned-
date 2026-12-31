# Project Status

Last updated: 2026-12-31

## Current phase

**Phase 1, Foundation: complete, except that the CI workflow has not run on GitHub yet.** It needs a pushed repository. Every command it uses for checks, tests and the Compose stack has passed locally. Phase 2 has not started.

Phase 0 was approved with the go-ahead for Phase 1.

## Phase 1 acceptance

| # | Criterion | Result |
|---|---|---|
| 1 | A clean copy starts with documented commands | Passed, both with Docker Compose and from source |
| 2 | API and worker connect to PostgreSQL and Valkey; health checks report failures | Passed. With Valkey stopped, readiness returned 503 and recovered after a restart |
| 3 | Lint, types, tests and build pass in CI on Node 24 and 26 | Tests and build passed locally on Node 24.11.1 and 26.15.1; lint and types on 24. **Not yet run on GitHub** |
| 4 | Invalid configuration stops startup with a clear message | Passed |
| 5 | One tenant cannot read another's rows, blocked by the database | Passed |
| 6 | Changing any character of a sample record makes verification fail; test vectors pass | Passed |
| 7 | No secrets in the repository, checked automatically | Passed |

## Test results

- 67 of 67 tests passed in 7 files, from clean copies, on Node 24.11.1 and Node 26.15.1, with PostgreSQL 18 and Valkey 9.
- `pnpm audit --prod`: no known vulnerabilities on 2026-12-31.

## What works

- Evidence library, offline verifier command and test vectors ([EVIDENCE.md](docs/EVIDENCE.md)).
- API and worker processes, health checks, structured logs, problem-details errors.
- Migrations, tenant isolation, outbox and idempotent event handling.

## What does not exist yet

Agent registration, authentication, registry, grants, tasks, disputes, reputation, payments, SDK and dashboard.

## Known issues

- No rate limiting, request tracing or OpenAPI document yet.
- `SECURITY.md` and `CODE_OF_CONDUCT.md` need contact addresses before the project is public.
- CI actions are pinned to version tags, not commit hashes.
- Several standards the design refers to are still drafts.
- Nothing has been committed to Git.

## Open questions for the founder

- The name BothSigned still needs a trademark check and registrations ([ADR-0011](docs/DECISIONS/0011-project-name.md)).
- User interviews: demand is still an assumption.

## Next steps

1. Commit, push to a private repository and confirm that CI passes.
2. Phase 2: organizations, developers, agents, keys and authentication.

## Launch blockers

Everything from Phase 2 on, plus trademark clearance, an independent security review and a legal review.

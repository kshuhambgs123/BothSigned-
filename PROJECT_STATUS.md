# Project Status

Last updated: 2026-12-31

## Current phase

**Phase 2, Identity and authentication: complete.** Its CI run on GitHub passed (commit `c082229`). The recovery commands and the OpenAPI document were added afterwards and have only been tested locally so far. Phase 3 (agent registry) has not started.

Phase 1 is complete. Its CI run on GitHub passed on Node 24 and 26.

## Phase 2 acceptance

| # | Criterion | Result |
|---|---|---|
| 1 | Agent registration works | Passed, with Ed25519 and P-256 keys |
| 2 | Identity verification works | Passed, also with an example client that shares no code with the server |
| 3 | Invalid credentials are rejected | Passed |
| 4 | Revoked credentials cannot authenticate | Passed. Tokens already issued also stop working |
| 5 | Key rotation works | Passed, for agents' keys and the server's own |
| 6 | Security tests pass | Passed |

## Test results

- 163 of 163 tests passed in 11 files, from clean copies, on Node 24.11.1 and Node 26.15.1, with PostgreSQL 18 and Valkey 9.
- 30 protections were disabled one at a time to see whether the tests notice. 29 were caught. The test for the last one was improved and then caught it in 3 of 3 runs.
- The example client passed against the Docker Compose stack.
- `pnpm audit --prod`: no known vulnerabilities on 2026-12-31.

These results do not replace an independent security review.

## What works

- Organizations, roles, API keys, agents, key management, agent sign-in and audit log ([IDENTITY.md](docs/IDENTITY.md)).
- Evidence library, offline verifier command and test vectors ([EVIDENCE.md](docs/EVIDENCE.md)).
- API and worker processes, health checks, structured logs, rate limiting, migrations, tenant isolation and event handling.

## What does not exist yet

Agent registry, grants, tasks, disputes, reputation, payments, SDK and dashboard. A signed-in agent can only read its own identity.

## Known issues

- Identity limits are listed in [IDENTITY.md](docs/IDENTITY.md#known-limitations).
- No request tracing yet.
- `SECURITY.md` and `CODE_OF_CONDUCT.md` still need contact addresses, although the repository is public.
- CI actions are pinned to version tags, not commit hashes.
- Several standards the design refers to are still drafts.

## Open questions for the founder

- Which domain will `PUBLIC_URL` use? It must be final before the first real agent is registered.
- The name BothSigned still needs a trademark check and registrations ([ADR-0011](docs/DECISIONS/0011-project-name.md)).
- User interviews: demand is still an assumption.

## Next steps

1. Push and confirm that CI passes.
2. Phase 3: agent registry with A2A Agent Cards, and domain verification.

## Launch blockers

Everything from Phase 3 on, plus trademark clearance, an independent security review and a legal review.

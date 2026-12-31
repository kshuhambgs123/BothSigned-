# Project Status

Last updated: 2026-12-31

## Resume here

**Phase 3, agent registry: built and tested locally, waiting to be pushed.** Updated after each finished step. A box is ticked only when the step is done and its tests pass.

- [x] Read the A2A v1.0.1 Agent Card definition and settle the design
- [x] Migration `0004` and Agent Card validation
- [x] Publish, version and withdraw cards, with ownership checks
- [x] Search with filters and pages
- [x] Domain verification
- [x] Interoperability test with the official A2A SDK
- [x] Attack tests, and tests proven by disabling protections
- [x] Clean-copy checks on Node 24, Node 26 and Docker
- [x] Documentation and acceptance table
- [ ] Commit, push (ask the founder first), CI

**Next action:** the first unticked box. After that, Phase 4 (grants and policies, see `docs/ROADMAP.md`): replace this list with the steps for it.

## Current phase

Phases 1 and 2 are complete. Their CI runs on GitHub passed; the latest is for commit `3597e02`.

## Phase 3 acceptance

| # | Criterion | Result |
|---|---|---|
| 1 | Developers can register agents | Passed |
| 2 | Agents can publish capabilities | Passed, by the agent itself or by a developer |
| 3 | Other agents can discover them | Passed. The official A2A SDK 1.3.0 reads the cards |
| 4 | Unauthorized modifications are rejected | Passed, by the API and separately by the database |
| 5 | Search results are correctly filtered | Passed |

## Test results

- 231 of 231 tests passed in 13 files, from clean copies, on Node 24.11.1 and Node 26.15.1, with PostgreSQL 18 and Valkey 9.
- 18 registry protections were disabled one at a time, and the tests caught all 18.
- Searches took 5 to 35 ms with 20,000 listed agents, on one laptop with one user.
- `pnpm audit --prod`: no known vulnerabilities on 2026-12-31.

These results do not replace an independent security review.

## What works

- Organizations, roles, API keys, agents, key management, agent sign-in and audit log ([IDENTITY.md](docs/IDENTITY.md)).
- Agent registry with search, and domain verification ([REGISTRY.md](docs/REGISTRY.md)).
- Evidence library, offline verifier command and test vectors ([EVIDENCE.md](docs/EVIDENCE.md)).
- API and worker processes, health checks, structured logs, rate limiting, migrations, tenant isolation and event handling.

## What does not exist yet

Grants, tasks, disputes, reputation, payments, SDK and dashboard. A signed-in agent can only read its own identity and manage its own registry entry.

## Known issues

- Identity limits are listed in [IDENTITY.md](docs/IDENTITY.md#known-limitations).
- Registry limits are listed in [REGISTRY.md](docs/REGISTRY.md#known-limitations).
- The A2A JavaScript SDK 1.3.0 signs some cards incorrectly ([details](docs/REGISTRY.md#using-the-official-javascript-sdk)). Not yet reported to its authors.
- No request tracing yet.
- `SECURITY.md` and `CODE_OF_CONDUCT.md` still need contact addresses, although the repository is public.
- CI actions are pinned to version tags, not commit hashes.
- Several standards the design refers to are still drafts.

## Open questions for the founder

- Which domain will `PUBLIC_URL` use? It must be final before the first real agent is registered.
- The name BothSigned still needs a trademark check and registrations ([ADR-0011](docs/DECISIONS/0011-project-name.md)).
- User interviews: demand is still an assumption.

## Launch blockers

Everything from Phase 4 on, plus trademark clearance, an independent security review and a legal review.

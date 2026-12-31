# Project Status

Last updated: 2026-12-31

## Resume here

**Phase 4 is complete. Next: Phase 5, tasks between agents (A2A).** Not started; it needs the founder's go-ahead.

Before Phase 5, the [roadmap](docs/ROADMAP.md#checkpoints-for-the-founder) asks whether to continue, narrow or change direction, based on interviews.

- [ ] Settle the design: task states, idempotency, timeouts and retries, webhooks (start from EX-1 to EX-5 in [PRD.md](docs/PRD.md))
- [ ] Implementation steps, to be listed after the design

The phase brief is in `prompt.md` on the founder's computer.

## Current phase

Phases 1 to 4 are complete. The latest passing CI run on GitHub is for Phase 3, commit `739652d`. Check the [Actions page](https://github.com/kshuhambgs123/BothSigned-/actions) for Phase 4.

## Phase 4 acceptance

| # | Criterion | Result |
|---|---|---|
| 1 | An agent cannot access unauthorized resources | Passed. Everything is refused without a grant |
| 2 | Delegated permissions cannot exceed the original authority | Passed, checked when passed on and at every use |
| 3 | Expired permissions are rejected | Passed |
| 4 | Revoked permissions take effect correctly | Passed, including everything passed on, and while a delegation is under way |

The service that asks for a decision must itself make sure which agent it is talking to ([details](docs/ACCESS.md#your-service-must-authenticate-the-agent)).

## Test results

- 296 of 296 tests passed in 16 files, from clean copies, on Node 24.11.1 and Node 26.15.1, with PostgreSQL 18 and Valkey 9. One test was made stricter afterwards, and all 296 passed again on Node 24.
- 34 access protections were disabled one at a time. The tests first missed 6, so tests were added or improved, and now all 34 are caught.
- Access decisions typically took about 10 ms in Docker on one laptop, with 10 questions at a time, with or without 100 policy rules.
- `pnpm audit --prod`: no known vulnerabilities on 2026-12-31.

These results do not replace an independent security review.

## What works

- Organizations, roles, API keys, agents, key management, agent sign-in and audit log ([IDENTITY.md](docs/IDENTITY.md)).
- Agent registry with search, and domain verification ([REGISTRY.md](docs/REGISTRY.md)).
- Grants, delegation between agents, organization policies and recorded access decisions ([ACCESS.md](docs/ACCESS.md)).
- Evidence library, offline verifier command and test vectors ([EVIDENCE.md](docs/EVIDENCE.md)).
- API and worker processes, health checks, structured logs, rate limiting, migrations, tenant isolation and event handling.

## What does not exist yet

Tasks, disputes, reputation, payments, SDK and dashboard. Agent tokens are accepted only by BothSigned itself, not yet by other services.

## Known issues

- Identity limits are listed in [IDENTITY.md](docs/IDENTITY.md#known-limitations).
- Registry limits are listed in [REGISTRY.md](docs/REGISTRY.md#known-limitations).
- Access limits are listed in [ACCESS.md](docs/ACCESS.md#known-limitations).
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

Everything from Phase 5 on, plus trademark clearance, an independent security review and a legal review.

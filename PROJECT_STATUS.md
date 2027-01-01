# Project Status

Last updated: 2027-01-01

## Resume here

**Phase 5 is complete. Next: Phase 6, signed evidence and verification.** Not started; it needs the founder's go-ahead.

- [ ] Settle the design: how a task becomes an agreement both sides sign, what gets hashed, and how checks run (start from EV-1 onward in [PRD.md](docs/PRD.md))
- [ ] Implementation steps, to be listed after the design

The phase brief is in `prompt.md` on the founder's computer.

## Current phase

Phases 1 to 5 are complete. The latest passing CI run on GitHub is for Phase 4, commit `5e048c5`. Check the [Actions page](https://github.com/kshuhambgs123/BothSigned-/actions) for later phases.

## Phase 5 acceptance

| # | Criterion | Result |
|---|---|---|
| 1 | Agents can communicate | Passed. Agents of two organizations exchange messages, questions and results, tested with the official A2A JavaScript SDK as the client |
| 2 | Tasks can be created and tracked | Passed: by reading, listing, streaming and signed webhooks |
| 3 | Failed tasks are handled correctly | Passed. Lost attempts are repeated a limited number of times, deadlines are enforced, and both organizations can find what failed |
| 4 | Duplicate requests do not cause duplicate execution | Passed, with a limit: a repeated request never creates a second task, and only one end is accepted. After a crash, an agent can be given the same task again, so its own side effects can happen twice ([details](docs/TASKS.md#receive-tasks)) |
| 5 | Event history is maintained | Passed. It is complete, in order, and cannot be changed through the API |

Design decisions, including why MCP is not used here: [ADR-0013](docs/DECISIONS/0013-tasks.md).

## Test results

- 357 of 357 tests passed in 20 files, from clean copies, on Node 24 and Node 26.15.1, with PostgreSQL 18 and Valkey 9.
- 63 protections of tasks and webhooks were disabled one at a time. The tests first missed 5, so tests were added, and now all 63 are caught.
- The Docker Compose stack and the three examples work.
- `pnpm audit --prod`: no known vulnerabilities on 2027-01-01.
- Speed under load was not measured for tasks.

These results do not replace an independent security review.

## What works

- Organizations, roles, API keys, agents, key management, agent sign-in and audit log ([IDENTITY.md](docs/IDENTITY.md)).
- Agent registry with search, and domain verification ([REGISTRY.md](docs/REGISTRY.md)).
- Grants, delegation between agents, organization policies and recorded access decisions ([ACCESS.md](docs/ACCESS.md)).
- Tasks between agents over A2A 1.0, with retries, deadlines, streaming and signed webhooks ([TASKS.md](docs/TASKS.md)).
- Evidence library, offline verifier command and test vectors ([EVIDENCE.md](docs/EVIDENCE.md)).
- API and worker processes, health checks, structured logs, rate limiting, migrations, tenant isolation and event handling.

## What does not exist yet

Signed records of tasks on the server, disputes, reputation, payments, SDK and dashboard. Agent tokens are accepted only by BothSigned itself, not yet by other services.

## Known issues

- Identity limits are listed in [IDENTITY.md](docs/IDENTITY.md#known-limitations).
- Registry limits are listed in [REGISTRY.md](docs/REGISTRY.md#known-limitations).
- Access limits are listed in [ACCESS.md](docs/ACCESS.md#known-limitations).
- Task limits are listed in [TASKS.md](docs/TASKS.md#known-limitations).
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

Everything from Phase 6 on, plus trademark clearance, an independent security review and a legal review.

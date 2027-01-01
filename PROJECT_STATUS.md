# Project Status

Last updated: 2027-01-01

## Resume here

Phases 1 to 6 are complete. **Next: Phase 7 (trust and disputes), after the founder's approval.** Start by reading its brief in `prompt.md` on the founder's computer and its requirements in the [PRD](docs/PRD.md).

The CI results for each pushed commit are on the [Actions page](https://github.com/kshuhambgs123/BothSigned-/actions).

## Phase 6 acceptance

| # | Criterion | Result |
|---|---|---|
| 1 | Evidence can be submitted | Passed. Agents submit agreements, events, deliveries, verdicts and outcomes that they signed themselves. People can submit verdicts |
| 2 | Signatures can be verified | Passed: by the server on every read, and offline with the `bothsigned-verify` command |
| 3 | Tampering can be detected | Passed for changed, removed and reordered statements and exchanged contents, also when changed directly in the database. With a limit: an operator who rewrites the whole log is noticed only by someone who kept an earlier checkpoint |
| 4 | Invalid evidence is rejected | Passed. Wrong, revoked or foreign keys, changed bytes, wrong roles, missing contents and wrong grants are refused |
| 5 | Verification results are auditable | Passed. Verdicts are signed statements in the record, with method and tool. Built-in checks can be repeated offline |

Authenticity, integrity and correctness are separate answers in the library, the command and the API. Design decisions: [ADR-0014](docs/DECISIONS/0014-evidence-and-verification.md).

## Test results

- 490 of 490 tests passed in 26 files, from clean copies, on Node 24 and Node 26.15.1, with PostgreSQL 18 and Valkey 9.
- 76 protections of records and checks were disabled one at a time. The tests first missed 21. Now 70 are caught. One was redundant and was removed. The other 5 have a second protection behind them, so disabling only one has no effect.
- A test showed that running checks on a thread could end the whole worker. They now run in a separate process.
- The Docker Compose stack and the four examples work. A record exported from it was verified offline.
- `pnpm audit --prod`: no known vulnerabilities on 2027-01-01.
- Verifying a record with the maximum of 200 statements took about 19 ms on a laptop. Speed under load was not measured.

These results do not replace an independent security review.

## What works

- Organizations, roles, API keys, agents, key management, agent sign-in and audit log ([IDENTITY.md](docs/IDENTITY.md)).
- Agent registry with search, and domain verification ([REGISTRY.md](docs/REGISTRY.md)).
- Grants, delegation between agents, organization policies and recorded access decisions ([ACCESS.md](docs/ACCESS.md)).
- Tasks between agents over A2A 1.0, with retries, deadlines, streaming and signed webhooks ([TASKS.md](docs/TASKS.md)).
- Signed records with built-in checks, verdicts by agents and people, a log with checkpoints, deletable contents, and an offline verifier ([EVIDENCE.md](docs/EVIDENCE.md)).
- API and worker processes, health checks, structured logs, rate limiting, migrations, tenant isolation and event handling.

## What does not exist yet

Disputes, reputation, payments, SDK and dashboard. Agent tokens are accepted only by BothSigned itself, not yet by other services.

## Known issues

- Identity limits are listed in [IDENTITY.md](docs/IDENTITY.md#known-limitations).
- Registry limits are listed in [REGISTRY.md](docs/REGISTRY.md#known-limitations).
- Access limits are listed in [ACCESS.md](docs/ACCESS.md#known-limitations).
- Task limits are listed in [TASKS.md](docs/TASKS.md#known-limitations).
- Evidence limits are listed in [EVIDENCE.md](docs/EVIDENCE.md#known-limitations).
- The A2A JavaScript SDK 1.3.0 signs some cards incorrectly ([details](docs/REGISTRY.md#using-the-official-javascript-sdk)). Not yet reported to its authors.
- No request tracing yet.
- `SECURITY.md` and `CODE_OF_CONDUCT.md` still need contact addresses, although the repository is public.
- CI actions are pinned to version tags, not commit hashes.
- Several standards the design refers to are still drafts.

## Open questions for the founder

- Which domain will `PUBLIC_URL` use? It must be final before the first real agent is registered. The names of the signed statement types need one too.
- The name BothSigned still needs a trademark check and registrations ([ADR-0011](docs/DECISIONS/0011-project-name.md)).
- User interviews: demand is still an assumption.

## Launch blockers

Everything from Phase 7 on, plus trademark clearance, an independent security review and a legal review.

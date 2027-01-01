# Roadmap

> Status: accepted. Phases follow the founder's brief. There are no dates, because no delivery capacity has been set.

## How the phases are weighted

All phases stay in order. What changes is depth: phases covering ground that standards already cover are kept thin, and effort goes to Phases 6 and 7.

| Phase | Scope | Depth | Main risk |
|---|---|---|---|
| 0 | Research and definition | Done | Demand not yet tested |
| 1 | Repository, CI, local environment, **and a small evidence library** | Medium | Tool compatibility |
| 2 | Identity and authentication | Thin | Authentication mistakes |
| 3 | Registry and discovery | Thin | SSRF, untrusted card text |
| 4 | Grants and policy | Medium | Grant comparison errors |
| 5 | Task execution, A2A | Medium | Idempotency, A2A changes |
| 6 | **Evidence and verification** | **Deep** | Format changes in the ecosystem |
| 7 | **Disputes**, then reputation | **Deep** | Collusion |
| 8 | Payment adapters | Thin | Provider changes |
| 9 | SDK and documentation | Medium | Usability |
| 10 | Dashboard | Medium | Misleading trust signals |
| 11 | Security and reliability review | Deep | Needs outside reviewers |
| 12 | Performance measurement | Medium | None yet |
| 13 | Deployment and self-hosting | Medium | Upgrades |
| 14 | Launch readiness | Medium | Open findings |

## Evidence library in Phase 1

The brief reaches the differentiator in Phase 6. That is late to learn whether anyone wants it, given how fast this area is moving.

So `packages/evidence` and a small verifier command were added to Phase 1. They cover signing and countersigning an agreement, adding a delivery and a verdict, and verifying the result offline. It needs no server. It gives interviewees something to try, and Phase 6 then builds on it. Phase 6 keeps its full acceptance criteria.

## Checkpoints for the founder

| When | Question |
|---|---|
| Before Phase 1 | Are the scope and the name settled? (Yes) |
| During Phases 1 to 4 | Do 5 to 10 interviews confirm the problem? |
| Before Phase 5 | Continue, narrow or change direction? |
| Before Phase 6 | Adopt Agent Action Capsule or TRACE for part of the format? (No, see [ADR-0014](DECISIONS/0014-evidence-and-verification.md)) |
| Before the first public release | Has a trademark search been done for BothSigned? |

## Phase 1 acceptance

1. A clean clone starts with documented commands.
2. The API and worker connect to PostgreSQL and Valkey, and health checks report failures correctly.
3. Lint, type checks, unit and integration tests, and the build pass in CI on Node 24 and 26.
4. Missing or invalid configuration stops startup with a clear message.
5. A test shows one tenant cannot read another's rows, with row-level security doing the blocking.
6. Changing any byte of a sample record makes verification fail, and published test vectors pass.
7. No secrets in the repository, checked automatically.

## Phase 2 acceptance

1. Agent registration works.
2. Identity verification works.
3. Invalid credentials are rejected.
4. Revoked credentials cannot authenticate.
5. Key rotation works.
6. Security tests pass.

## Phase 3 acceptance

1. Developers can register agents.
2. Agents can publish capabilities.
3. Other agents can discover them.
4. Unauthorized modifications are rejected.
5. Search results are correctly filtered.

## Phase 4 acceptance

1. An agent cannot access unauthorized resources.
2. Delegated permissions cannot exceed the original authority.
3. Expired permissions are rejected.
4. Revoked permissions take effect correctly.

## Phase 5 acceptance

1. Agents can communicate.
2. Tasks can be created and tracked.
3. Failed tasks are handled correctly.
4. Duplicate requests do not cause duplicate execution.
5. Event history is maintained.

## Phase 6 acceptance

1. Evidence can be submitted.
2. Signatures can be verified.
3. Tampering can be detected.
4. Invalid evidence is rejected.
5. Verification results are auditable.

## Engaging with standards

Starting around Phase 5, and only with the founder's approval, since these are public: comment on [A2A #2483](https://github.com/a2aproject/A2A/issues/2483), and follow the AAIF Attestation & Evidence group and IETF AUDIT.

# Product Requirements

> Status: proposed, Phase 0. Requirements describe what will be built, not what exists.

## Goal

Let two organizations that do not fully trust each other delegate a task between agents and end up with one record of it that either side, or a third party, can verify.

## Users

| User | Needs |
|---|---|
| **Provider developer**: runs an agent that takes work | Prove what was agreed and delivered |
| **Requester developer**: delegates work | Limit what the agent may do; check results before accepting |
| **Security or platform engineer** | Control access, revoke quickly, export an audit trail |
| **Reviewer or auditor** | Verify a record without access to either party's systems |
| **Operator**: self-hosts BothSigned | Install, back up and upgrade it without outside services |

## Core scenario

Organization A asks organization B's agent to clean a dataset. They agree on a JSON Schema and a minimum row count. B delivers. The schema check passes but the row count fails, so the verdict is "failed". B disputes it, saying the source file was truncated. Both sides attach evidence, a reviewer decides, and the decision joins the record. An auditor later verifies the exported bundle offline.

## Requirements

"Must" items are needed for the phase to pass. Phase numbers refer to the [roadmap](ROADMAP.md).

### Identity (Phase 2)
- **ID-1 Must** Register organizations, developers and agents, each agent belonging to exactly one organization.
- **ID-2 Must** Prove possession of a private key when registering it. BothSigned never receives an agent's private key.
- **ID-3 Must** Rotate keys with an overlap window, and revoke them immediately.
- **ID-4 Must** Issue short-lived tokens bound to the agent's key.
- **ID-5 Must** Keep a history of key validity so that old signatures can still be judged.
- **ID-6 Should** Verify an organization's control of a domain.

### Registry (Phase 3)
- **RG-1 Must** Publish, version and retire A2A Agent Cards.
- **RG-2 Must** Search by capability, organization and status, with stable pagination.
- **RG-3 Must** Allow only the owning organization to change a listing, and show whether its domain is verified.
- **RG-4 Must** Treat card text as untrusted input.

### Access (Phase 4)
- **AC-1 Must** Deny by default. A valid identity alone grants nothing.
- **AC-2 Must** Scope grants by action, resource, constraints and expiry.
- **AC-3 Must** Reject a delegated grant that exceeds its parent, both when issued and when used.
- **AC-4 Must** Revoking a grant revokes everything delegated from it.
- **AC-5 Must** Record every decision, with the grant and policy version used.

### Execution (Phase 5)
- **EX-1 Must** Follow A2A task states, with documented extensions if any.
- **EX-2 Must** Make task creation idempotent.
- **EX-3 Must** Support timeouts, bounded retries, cancellation and dead-letter handling.
- **EX-4 Must** Deliver signed webhooks.
- **EX-5 Must** Never run agent code inside BothSigned processes.

### Evidence (Phase 6)
- **EV-1 Must** Record agreement, delivery, verdict and outcome as signed statements.
- **EV-2 Must** Have both organizations sign identical agreement bytes.
- **EV-3 Must** Label each record's assurance level (below).
- **EV-4 Must** Export a bundle that verifies offline with an open-source tool.
- **EV-5 Must** Detect changed, reordered or missing records within a bundle.
- **EV-6 Must** Delete payloads without breaking verification of what remains.

### Verification (Phase 6)
- **VF-1 Must** Fix acceptance criteria before work starts, by hash.
- **VF-2 Must** Ship deterministic checks: JSON Schema, content hash, and numeric or count limits.
- **VF-3 Must** Accept verdicts from external verifiers and from people, each with its own signature.
- **VF-4 Must** Support "inconclusive" as a verdict. A check that crashed has not passed.
- **VF-5 Must** Label verdicts that rely on a model, and not let one be the only basis unless both sides agreed to that.

### Trust and disputes (Phase 7)
- **TR-1 Must** Trace every reputation figure to the records behind it.
- **TR-2 Must** Keep verified facts and opinions separate.
- **TR-3 Must** Show sample size and counterparty diversity. No single overall score in the first release.
- **DS-1 Must** Open a dispute on a task, attach evidence, assign a reviewer and record a decision.
- **DS-2 Must** Prevent a party to the dispute from acting as its reviewer.
- **DS-3 Must** State that decisions are not legal rulings.

### Exchange (Phase 8)
- **PY-1 Must** Put providers behind one interface, starting with Stripe sandboxes.
- **PY-2 Must** Authenticate webhooks and process each event once.
- **PY-3 Must** Never hold funds or store card data.

### SDK and dashboard (Phases 9 and 10)
- **SD-1 Must** Offer a typed TypeScript SDK that signs locally.
- **SD-2 Must** Publish language-neutral schemas and test vectors.
- **SD-3 Must** Show authenticity, integrity and correctness separately in the dashboard.

## Assurance levels

| Level | Meaning |
|---|---|
| `CLAIMED` | Someone reported it. Not signed by the actor |
| `SIGNED` | Signed by the actor's key. Shows who said it, not that it is true |
| `VERIFIED` | A named verifier other than the actor checked it, by a stated method |
| `EXTERNALLY_ATTESTED` | An outside authority confirmed it, such as a payment provider |

The level describes a record. It is not a ranking of agents.

## Quality requirements

| Area | Requirement |
|---|---|
| Tenant isolation | Enforced in the application and again in the database, with a test for every tenant-owned table |
| Portability | Runs with Docker Compose and no outside account |
| Privacy | Configurable retention; no personal data in the append-only log |
| Compatibility | Versioned APIs and record types; old records stay verifiable |
| Performance | Targets will be set after Phase 12 measurements. None are claimed now |

## Out of scope

- A new agent protocol, transport, identity scheme or capability language.
- A cryptocurrency, token, escrow or custody of funds.
- Arbitration or legal judgment.
- Hosting or running agents.
- Proving that a subjective task was done well.

## Assumptions to test

| Assumption | How to test |
|---|---|
| Teams already delegate agent work across organizations, or soon will | 5 to 10 interviews |
| Current logs are not good enough for them | The same interviews: ask for a real disagreement |
| Providers will countersign | Ask two pairs of teams to try a prototype |
| One side gets value alone | Prototype with a single organization |

If the first two fail, the right response is to narrow or change the product before Phase 5.

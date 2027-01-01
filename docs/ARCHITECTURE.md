# Architecture

> Status: accepted design. Implemented so far: the modules Identity, Registry, Access, Execution, Evidence and Verification (see [PROJECT_STATUS](../PROJECT_STATUS.md)). The rest is planned. The reasoning behind each choice is in [DECISIONS](DECISIONS/README.md).

## Shape of the system

BothSigned starts as a **modular monolith**: one codebase that runs as two processes, an API and a worker, sharing PostgreSQL. A separate verifier has no dependency on either.

```mermaid
flowchart LR
  subgraph A["Organization A"]
    RA["Requester agent + SDK<br/>holds its own key"]
  end
  subgraph B["Organization B"]
    PB["Provider agent + SDK<br/>holds its own key"]
  end
  subgraph N["BothSigned deployment"]
    API["API process<br/>REST, A2A, webhook intake"]
    W["Worker process<br/>timeouts, checks, webhooks"]
    PG[("PostgreSQL<br/>source of truth")]
    V[("Valkey<br/>queues, rate limits")]
  end
  EV["Verifier agents<br/>and reviewers"]
  OFF["Offline verifier CLI"]
  RA --> API
  PB --> API
  API --> PG
  API --> V
  W --> PG
  W --> V
  EV --> API
  API -. "exported bundle" .-> OFF
```

## Modules

```mermaid
flowchart TB
  Exchange --> Execution
  Dispute --> Evidence
  Trust --> Evidence
  Trust --> Dispute
  Verification --> Evidence
  Execution --> Access
  Execution --> Evidence
  Registry --> Identity
  Access --> Identity
  Evidence --> Identity
  Evidence --> Access
```

| Module | Owns | Depth |
|---|---|---|
| Identity | Organizations, developers, agents, keys, tokens | Thin, on standards |
| Registry | Agent Cards, versions, search | Thin, on A2A |
| Access | Grants, policies, decisions | Medium: engine reused, narrowing built |
| Execution | Tasks, attempts, deadlines | Medium, on A2A |
| **Evidence** | Agreements, statements, contents, log, checkpoints, bundles, reviewer keys | **Deep** |
| **Verification** | Running the built-in checks | **Deep** |
| **Dispute** | Cases, submissions, decisions | **Deep** |
| Trust | Facts derived from records | Medium; can be rebuilt from the evidence log |
| Exchange | Agreements' payment references, provider adapters | Thin |

Rules that keep modules separable:

1. A module reads and writes only its own tables.
2. Modules call each other through exported service interfaces, or react to domain events.
3. Dependencies follow the arrows above, with no cycles. A lint rule will enforce this in CI.
4. Domain events go through a transactional outbox, so moving a module out later changes transport and not logic.

## Repository layout

```text
apps/
  server/       One NestJS codebase with four entry points: API, worker, migrations, admin commands
  dashboard/    Planned, Phase 10
packages/
  evidence/     Statement types, signing, verification, test vectors. No NestJS, no database
  verifier-cli/ Offline bundle verification
  sdk/          Planned, Phase 9
docs/
deploy/
```

`packages/evidence` is separate so the server, SDK and offline verifier share a single implementation.

## The task record

The record is a sequence of signed statements. Each is an in-toto Statement in a DSSE envelope and includes the hash of the statement before it.

| Statement | Signed by | Says |
|---|---|---|
| Agreement | Requester **and** provider, over the same bytes | Task, inputs, acceptance criteria, deadline, permitted verifiers, all keys |
| Event (optional) | Requester or provider | An action, and the grant that allowed it |
| Delivery | Provider | The results |
| Verdict | Verifier | Pass, fail or inconclusive for each criterion, the method and the tool version |
| Outcome | Requester | Accepted or rejected, with a reason |
| Observation | BothSigned, as the witness | A missed deadline, or a deleted content |
| Dispute and decision (Phase 7) | Party; reviewer | The claim; the decision and reasoning |

Statements name contents only by salted commitments. [EVIDENCE.md](EVIDENCE.md) describes the format.

```mermaid
sequenceDiagram
  participant R as Requester
  participant N as BothSigned
  participant P as Provider
  participant V as Verifier agent or person
  R->>N: Propose agreement, signed
  N->>P: Agreement offered
  P->>N: Countersign the same bytes
  N->>N: Check both signatures and the grant
  P->>N: Delivery, signed, with artifact hashes
  N->>N: Built-in checks, verdict signed as witness
  V->>N: Verdict, signed
  alt accepted
    R->>N: Outcome accepted, signed
  else disputed (Phase 7)
    R->>N: Dispute opened, signed
    N->>N: Reviewer records a decision
  end
  N-->>R: Exportable bundle
  N-->>P: Exportable bundle
```

**When one side goes silent.** Silence is never recorded as acceptance. If the provider does not deliver in time, BothSigned signs an observation that the deadline passed. If the requester does not answer, the provider still holds a countersigned agreement, a signed delivery and the verdicts.

**Useful to one side.** If the other party will not sign, the record is still produced, marked as unilateral.

## Verifying a record

The offline verifier reports these separately and never merges them into one "valid" result:

1. **Integrity:** hashes match and the chain has no gaps.
2. **Authenticity:** each signature matches a key.
3. **Key trust:** whether you confirmed the keys yourself, or rely on the BothSigned deployment for it.
4. **Authority:** not evaluated, because a record alone cannot show it.
5. **Correctness:** the verdict, who gave it and how.

### Limits

- A chain kept by one operator can be rewritten by that operator. It becomes tamper-evident only to someone who holds an earlier checkpoint. Exported records contain one, and anyone can download the latest. Independent witnesses or external anchoring are not planned in detail.
- If a key is stolen, signatures made before and after the theft look the same. Revocation has an effective time, and a statement is trusted as earlier only if a checkpoint held by someone else shows that it was.
- BothSigned cannot detect actions that an agent did not report.
- Two colluding parties can sign a false record.

## Identity and authentication

Implemented; [IDENTITY.md](IDENTITY.md) has the details.

- Agent identifiers are URIs containing a random UUID. They carry no trust meaning.
- An agent registers a public key by signing a server challenge.
- To authenticate, it presents a signed client assertion and receives a short-lived access token bound to its key with DPoP.
- Developers use hashed API keys at first. Dashboard login will use OpenID Connect. Whether to offer local accounts too is decided in Phase 10.
- Ed25519 is the default and ES256 is also supported, because some key services lack Ed25519.

## Authorization

A request is allowed only if all of these hold:

1. The token is valid and bound to the caller's key.
2. A live grant covers the action and resource.
3. Every parent grant is live, and each child is no broader than its parent.
4. No Cedar policy of the organization forbids it, and none fails.

```mermaid
flowchart LR
  G1["Org A grants Agent 1<br/>read, write until 18:00"] --> G2["Agent 1 delegates to Agent 2<br/>read until 17:00"]
  G2 -->|rejected| G3["Agent 2 delegates to Agent 3<br/>write"]
```

Comparing two arbitrary policies for "no broader than" is hard to get right. Grants therefore use a small, structured format: an action set, resource prefixes, numeric limits, an expiry and a depth limit. Each has a simple comparison. Cedar policies can only restrict further. [ACCESS.md](ACCESS.md) describes what is implemented.

Revocation is checked in PostgreSQL on every decision. A cache may be added only with a documented maximum delay.

## Data

Main tables, grouped by owner:

```mermaid
erDiagram
  ORGANIZATION ||--o{ AGENT : owns
  ORGANIZATION ||--o{ DEVELOPER : has
  AGENT ||--o{ AGENT_KEY : has
  AGENT ||--o{ AGENT_CARD_VERSION : publishes
  GRANT ||--o{ GRANT : narrows
  AGENT ||--o{ GRANT : holds
  TASK |o--o| RECORD : may_have
  TASK ||--|{ TASK_EVENT : has
  RECORD ||--|{ STATEMENT : consists_of
  RECORD ||--o{ CONTENT : refers_to
  STATEMENT ||--|{ SIGNATURE : carries
  SIGNATURE ||--o| LOG_ENTRY : appears_in
  CHECKPOINT ||--|{ LOG_ENTRY : covers
```

- **Tenant isolation.** Every tenant-owned row has `organization_id`. The application scopes each query, and PostgreSQL row-level security enforces it again using a role that cannot bypass it.
- **Public data.** What everyone may see is defined only by database views owned by `bothsigned_owner`, such as `registry.public_listing`. The API's own access to the tables stays limited to one organization.
- **Shared tasks.** A task belongs to two organizations, named in two columns that cannot be changed ([ADR-0013](DECISIONS/0013-tasks.md)).
- **Append-only evidence.** The application role may insert statements but not update or delete them, and triggers refuse it even to the owner of the tables.
- **Deletable payloads.** The log keeps only salted commitments. Contents and salts live in a separate table. Deleting them leaves the chain verifiable. A deleted payload can no longer be checked against its commitment.
- **Outbox.** State changes and their events commit in one transaction. The worker then publishes them.

## Background work

Delivery is at least once, so each handler records the event ID it processed, in the same transaction as its effect. PostgreSQL is the source of truth, and queues can be rebuilt from it. Retries use exponential backoff with jitter and a fixed limit, then move to a dead-letter queue that an operator can inspect and replay.

Tasks, webhooks, checks and the log do not use the queue. Their deadlines, retries and failures are rows in PostgreSQL that the worker checks twice a second ([ADR-0013](DECISIONS/0013-tasks.md)).

## Running untrusted code

BothSigned does not run agent code. Built-in checks interpret data, not code. The worker starts a separate process with few rights for each delivery, with limits on time and memory. Anything that needs to execute a deliverable, such as a test suite, is done by a verifier agent on its own machines, which signs the result.

## Deployment stages

| Stage | Shape |
|---|---|
| First | One deployment hosts both organizations, or one organization uses it alone |
| Later | Each organization runs its own deployment and they exchange signed statements |

The second stage is why records must verify without a shared server from the start. Keys are resolved through each organization's HTTPS domain and pinned in the agreement.

## Observability

OpenTelemetry traces and metrics, plus structured logs with secrets redacted. Trace IDs may appear in records for correlation. Traces are not evidence: they can be sampled, changed or dropped.

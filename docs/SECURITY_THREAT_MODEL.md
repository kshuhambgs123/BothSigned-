# Security Threat Model

> Status: updated for Phase 6. **Only the controls listed under [Implemented so far](#implemented-so-far) exist.** The phase column says when each is due. Review this document at the end of every phase.

## What we protect

1. Signing keys: agents', organizations' and BothSigned's own.
2. The integrity and completeness of task records.
3. Separation between organizations.
4. Grants and policies.
5. Task inputs and outputs, which may be confidential or personal.
6. The meaning of a verdict or reputation figure.

## Who might attack

| Actor | Can do |
|---|---|
| Outsider | Call public endpoints, register fake agents |
| Malicious tenant | Use a valid account to reach other tenants or poison listings |
| Dishonest counterparty | Sign false claims, withhold signatures, dispute in bad faith |
| Colluding pair | Produce genuine signatures on fake work |
| Compromised agent | Use its key and grants; may be under prompt injection |
| BothSigned operator | Read and change everything on their server |
| Supply-chain attacker | Compromise a dependency or a build |

## Trust boundaries

```mermaid
flowchart LR
  I["Internet: agents, developers"] -->|"1"| API
  API["API"] -->|"2"| DB[("PostgreSQL / Valkey")]
  W["Worker"] -->|"3 outbound"| X["Webhooks"]
  W -->|"7 contents from strangers"| C["Process for checks"]
  PSP["Payment provider"] -->|"4 webhooks"| API
  API -->|"5"| K["Signer / KMS"]
  API -->|"6 exported bundle"| T["Third-party verifier"]
```

## Threats

| ID | Threat | Planned control | Phase | What remains |
|---|---|---|---|---|
| T1 | Reading or changing another tenant's data by ID (OWASP API1) | Scoped queries, database row-level security, a cross-tenant test per endpoint | 1–2 | Errors in shared-task access rules |
| T2 | Stolen token | Short lifetime, bound to the key with DPoP | 2 | Theft of the key itself |
| T3 | Request replay | DPoP nonce and ID tracking, idempotency keys | 2, 5 | Clock skew window |
| T4 | Registering someone else's key or identity | Proof of possession; domain verification | 2–3 | Lookalike names |
| T5 | Stolen agent key | Immediate revocation, key history, signatures dated by checkpoints | 2, 6 | Forged records between theft and revocation |
| T6 | Delegation gains authority | Structured grants compared at issue and at use; every grant in the chain must allow the request; depth limit ([ACCESS.md](ACCESS.md)) | 4 | Bugs in comparison, reduced by property-based tests; no outside review yet |
| T7 | Revoked grant still works | Database check on each decision; revocation covers descendants and is checked again along the chain | 4 | Requests already in progress |
| T8 | Signed claim taken as true | Assurance levels; separate results in API and dashboard | 6 | Users who ignore the labels |
| T9 | Operator rewrites history | Signed checkpoints that anyone can keep; external anchoring later | 6 | **Undetectable if nobody keeps a checkpoint** |
| T10 | Party leaves out unfavorable events | Hash-linked records, delivery deadlines, BothSigned observations | 6 | Actions outside BothSigned are invisible |
| T11 | Dispute over which bytes were signed | DSSE signs exact bytes; typed payloads; published test vectors | 6 | Other implementations' bugs |
| T12 | Criteria changed after the fact | Criteria hash inside the countersigned agreement | 6 | Vague criteria |
| T13 | Malicious deliverable attacks the verifier | No execution in-process; size, depth and time limits; external sandbox | 6 | Flaws in parsers and sandboxes |
| T14 | Prompt injection against a model-based verifier | Deterministic checks first; label model verdicts; not the sole basis by default | 6 | Not solved in general |
| T15 | Server-side request forgery through webhooks, endpoints or key URLs (API7) | Block private address ranges after DNS resolution, recheck redirects, isolate outbound traffic | 3, 5 | DNS rebinding edge cases |
| T16 | Attacker supplies the key URL in an Agent Card signature (`jku`) | Ignore unlisted `jku` values; use registered keys | 3 | None known |
| T17 | Prompt injection through Agent Card text | Mark as untrusted, limit length, escape output, document for consumers | 3 | Consumer agents may still obey it |
| T18 | Fake webhooks | Signature check on the raw body, time limit, event deduplication | 5, 8 | For webhooks we send: receivers that do not check. For those we receive (Phase 8): leaked shared secret |
| T19 | Fake accounts or collusion inflate reputation | Count distinct verified counterparties; show relationships; no single score | 7 | **Collusion can be made harder, not prevented** |
| T20 | Abusive disputes | Rate limits, participants only, visible history | 7 | Judgment by people |
| T21 | Resource exhaustion (API4) | Limits per organization, body and page limits, bounded queues | 1, 11 | Volume attacks need an upstream layer |
| T22 | Injection | Parameterized queries, schema validation, reject unknown fields | 1 | Raw SQL needs review |
| T23 | Secrets or personal data in logs | Redaction list, structured logging, tests | 1 | Free-text fields |
| T24 | Dependency compromise (ASI04) | Lockfile, audit and license checks, minimal dependencies, signed releases with provenance | 1, 14 | Unknown vulnerabilities |
| T25 | BothSigned signing key theft | KMS option, rotation, narrow use | 2, 13 | Local-key deployments depend on host security |
| T26 | Backup exposes or loses evidence | Encrypted backups, restore tests, chain check after restore | 11, 13 | Deleted payloads survive in old backups until they expire |

Several of these also map to the [OWASP Top 10 for Agentic Applications](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/). A full mapping is due in Phase 11, once its category text has been read in the original.

## Implemented so far

| Threat | In place after Phase 6 | Still missing |
|---|---|---|
| T1 | Row-level security, separate database roles, a test that every tenant table is protected, cross-tenant tests of the endpoints. Only the two organizations of a task can read it | Outside review |
| T2 | 5-minute tokens bound to a key with DPoP; key status checked on every request | Developer API keys are not bound to anything |
| T3 | Single-use assertions and proofs; sign-in stops if this cannot be checked. Repeated messages and reports have no second effect | Server-provided DPoP nonces |
| T4 | Proof of possession with a single-use challenge; a key can be registered only once; domain verification by DNS, valid for 90 days | Lookalike names, automatic rechecks |
| T5 | Immediate, permanent revocation; public key history. The log shows which signatures existed by which checkpoint | Forged records between theft and revocation |
| T6, T7 | Grants compared at issue and at use; revocation covers descendants ([ACCESS.md](ACCESS.md)) | Revocation does not stop tasks that were already accepted |
| T8 | The library, the verifier and the API report integrity, authenticity and correctness separately, with an assurance level for each statement | Dashboard. Users who ignore the labels |
| T9 | One log for the whole deployment, signed checkpoints, public proofs that it only grew. Database rights and triggers refuse changes | Checkpoints are not handed out automatically, and there is no independent witness |
| T10 | Hash-linked records, compared with the expected last statement; missed deadlines signed by the witness | Actions outside BothSigned. No observation if the requester does not answer |
| T11 | Exact-byte signatures, one canonical encoding, test vectors. The server and the offline verifier use the same function | Second implementation |
| T12 | Each criterion is fixed by its commitment in the agreement that both signed. Definitions cannot be deleted while work is open | Vague criteria |
| T13 | Deliveries are never executed. Checks run in a process with limits on time and memory, without settings, without permission to write files or start programs. Schemas are interpreted, not compiled | Flaws in Node.js or the schema library. The process can read files of the container and is not cut off from the network |
| T14 | Results by a model are labelled, and an agreement that relies only on them must say so | BothSigned cannot tell whether a verifier hides that it used a model |
| T15 | BothSigned opens no address from a card or signature. DNS checks only ask for TXT records. Webhooks connect only to the public address that was checked, over HTTPS, and never follow redirects | The worker can still reach public addresses of your own network. Limit its outgoing traffic |
| T16 | `jku` is never opened. Only registered keys count | Nothing known |
| T17 | Length limits; invisible characters and reversed text refused; documented for consumers. Task contents are passed on unchanged | Misleading ordinary text cannot be detected |
| T18 | Webhooks are signed with Ed25519, with a key used for nothing else ([TASKS.md](TASKS.md#webhooks)) | |
| T21 | Limits for the size and number of statements, contents and waiting proposals, and for checks running at once. Body limits, request and header timeouts, page limits, rate limit per client address. Limits for waiting tasks, size of a task, open connections and webhooks | Limits per organization; attackers with many addresses |
| T22 | Parameterized queries, schema validation that rejects unknown fields | |
| T23 | Log redaction, no query strings in logs, tests | Secrets inside free text |
| T24 | Lockfile, license, secret and vulnerability checks in CI | Pinned CI action hashes, signed releases |
| T25 | Signing keys encrypted in the database; rotation, immediate withdrawal and change of the encryption key by command. The witness key is separate, and only the worker has it | KMS option, detection of misuse, a way to declare a leaked witness key |

## NIST design tenets

NIST [proposed ten tenets](https://www.nist.gov/blogs/cybersecurity-insights/design-tenets-agent-identity-management-systems) for agent identity systems on 2026-10-27. We use them as a checklist and do not claim conformance.

| Tenet | Where addressed |
|---|---|
| Distinct identification | Identity |
| Linking, delegation, attenuation | Access: grant chains |
| Least and zero standing privilege | Access: deny by default, expiry |
| Short-lived, revocable authorization | Identity, Access |
| Human-in-the-loop triggers | Verification and Dispute; approval before risky actions is **not yet designed** |
| Mandates and constraints | Agreement, grant limits |
| Policy separate from reasoning | Cedar |
| Deterministic access decisions | Cedar |
| Continuous monitoring | Telemetry, decision log |
| Immutable evidence independent of the agent | Evidence, within the limits of T9 and T10 |

## Privacy and legal inputs

This is engineering input, not legal advice.

- **Erasure.** [GDPR](https://publications.europa.eu/resource/celex/32016R0679) Article 17 can apply to data in a log. EU [guidelines on blockchain](https://www.edpb.europa.eu/system/files/2026-07/edpb_guidelines_202502_blockchain_v2_en.pdf) treat salted hashes as personal data. Applying them here is our analogy. Contents and salts of records can be deleted ([EVIDENCE.md](EVIDENCE.md#delete-contents)). Messages and results sent over A2A cannot yet.
- **Scoring people.** [Article 22 and the SCHUFA ruling](https://publications.europa.eu/resource/celex/62021CJ0634) may reach reputation about a sole trader. Figures must be explainable and open to challenge.
- **Log retention.** The [EU AI Act](https://publications.europa.eu/resource/celex/32024R1689) requires at least six months of logs for high-risk systems. [Regulation 2026/1744](https://publications.europa.eu/resource/celex/32026R1744) moved those duties to 2027-12-02 and 2028-08-02. Retention of contents is configurable. Using BothSigned does not make anyone compliant.
- **Payments.** BothSigned never holds funds. Licensing rules were not researched.

Not researched: the EU Cyber Resilience Act, and privacy law outside the EU.

## Needs independent review

Before any production-ready claim: the evidence format and verifier, the token flow, grant comparison, row-level security policies, and outbound request filtering.

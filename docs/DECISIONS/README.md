# Architecture Decision Records

Each record states the context, the decision, its consequences and what would make us revisit it. All were accepted with the go-ahead for Phase 1 on 2026-12-31.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-modular-monolith.md) | Modular monolith with API and worker processes | Accepted |
| [0002](0002-license.md) | Apache-2.0 | Accepted |
| [0003](0003-evidence-format.md) | DSSE envelopes with in-toto Statements | Accepted |
| [0004](0004-agent-identity.md) | Agents hold keys; OAuth tokens bound with DPoP | Accepted |
| [0005](0005-authorization.md) | Structured grants plus Cedar | Accepted |
| [0006](0006-tenant-isolation.md) | Row-level security in addition to application checks | Accepted |
| [0007](0007-persistence.md) | Kysely and SQL migrations | Accepted |
| [0008](0008-background-work.md) | Transactional outbox, BullMQ, Valkey | Accepted |
| [0009](0009-interoperability.md) | Build on A2A and MCP | Accepted |
| [0010](0010-product-scope.md) | Focus on countersigned task records | Accepted |
| [0011](0011-project-name.md) | Named BothSigned | Accepted |
| [0012](0012-tamper-evidence-and-erasure.md) | Hash chain, checkpoints and deletable payloads | Accepted |
| [0013](0013-tasks.md) | Hosted A2A inboxes, task clocks in PostgreSQL | Accepted |
| [0014](0014-evidence-and-verification.md) | Salted contents, a witness with a Merkle log, checks as data | Accepted |

# ADR-0012: Tamper evidence and erasure

- Status: Accepted (founder go-ahead for Phase 1, 2026-12-31)
- Date: 2026-12-31

## Context
Evidence should be permanent, while personal and confidential data must be deletable. A log kept by one operator can also be rewritten by that operator.

## Decision
- Each task's statements form a hash chain. Statements also enter an append-only log for the deployment.
- BothSigned regularly signs a checkpoint of the log and gives it to both parties with their records.
- The log holds salted commitments and pseudonymous identifiers only. Contents and salts live in a separate store and can be deleted.
- A deletion is itself recorded, without the deleted content.
- Retention is configurable, with a hold option for open disputes.
- Anchoring checkpoints externally (Rekor, a SCITT service or a timestamp authority) is an optional later feature, off by default.

## Alternatives
- Blockchain anchoring: adds a dependency and cost, and similar assurance is available from transparency logs.
- Storing contents in the log: makes erasure impossible.

## Consequences
- Tampering by the operator can be detected only by someone who holds an earlier checkpoint. Documentation must always say so.
- Once content is deleted, a dispute can no longer rely on it.
- Pseudonymous identifiers and commitments may still count as personal data, so legal review is needed before launch.

## Revisit when
Deployments begin exchanging records, or users ask for independent anchoring.

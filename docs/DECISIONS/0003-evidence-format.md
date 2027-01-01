# ADR-0003: Evidence format

- Status: Accepted (founder go-ahead for Phase 1, 2026-12-31). Confirmed in Phase 6 by [ADR-0014](0014-evidence-and-verification.md)
- Date: 2026-12-31

## Context
Records must be signed by several parties, verify offline and outlive this codebase. Many agent receipt formats exist. Most are individual drafts, and none covers agreed criteria, verdicts and outcomes.

## Decision
- Envelope: DSSE, which supports several signatures and signs exact bytes.
- Content: in-toto Statement v1, with our own versioned predicate types for agreement, delivery, verdict, outcome and dispute.
- Algorithms: Ed25519 by default, ES256 also allowed. The algorithm comes from the registered key, never from the message.
- RFC 8785 is used for content hashes, not for signature checks.
- Other formats, such as Agent Action Capsule, TRACE and AP2 mandates, attach by media type and hash.

## Alternatives
- **Agent Action Capsule:** closest fit for single actions, with TypeScript support and many test cases. It is an individual draft at revision 07 whose latest revision is days old, so it is risky as a foundation today. Evaluate again before Phase 6, for `ActionEvent` in particular.
- **TRACE:** aimed at runtime proof; pre-ratification.
- **JWS:** well supported, but multi-signature JSON serialization is less used, and in-toto tooling expects DSSE.
- **COSE and SCITT:** strong standards; TypeScript library maturity is unverified. Signed statements can be registered with a SCITT service later.

## Consequences
We must write a small TypeScript implementation, since in-toto lists no TypeScript bindings, and publish test vectors. Post-quantum algorithms can be added as new key types.

## Revisit when
Phase 6 begins, or a foundation or IETF group adopts a common format.

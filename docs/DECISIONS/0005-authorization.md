# ADR-0005: Structured grants plus Cedar

- Status: Accepted (founder go-ahead for Phase 1, 2026-12-31)
- Date: 2026-12-31

## Context
Delegated authority must never exceed its source. Policy engines decide individual requests, but proving that one arbitrary policy is narrower than another is difficult.

## Decision
- **Grants** are structured data: action set, resource prefixes, numeric limits, expiry and maximum depth. "No broader than" is a simple comparison for each field.
- The comparison runs when a grant is issued and again across the whole chain when it is used.
- **Cedar** evaluates organization policies, which can only restrict a grant further.
- Decisions are exposed in the AuthZEN format, so other engines can be connected.

Settled while building Phase 4:
- A grant belongs to the organization whose resources it covers, even after agents of other organizations pass it on.
- Policies accept only `forbid`. A rule that fails causes a refusal, because Cedar would skip it and might answer "allow".
- Cedar runs in a replaceable worker thread. Deeply nested input makes its WebAssembly module unusable until it is reloaded.
- Limits apply to single requests. Running totals would need reserving and releasing amounts, and belong with payments (Phase 8).

## Alternatives
- OpenFGA or SpiceDB: a separate service to run, and grant narrowing would still be ours to write.
- OPA: general-purpose, and its Node WebAssembly package describes itself as a work in progress.
- Biscuit tokens: narrowing is built in and works offline, but Node support needs testing. A candidate for separate deployments later.

## Consequences
Grants are deliberately less expressive than policies. Every decision needs a database read. The comparison code gets property-based tests and outside review.

## Revisit when
Users need relationship-based rules, or delegation without contacting BothSigned.

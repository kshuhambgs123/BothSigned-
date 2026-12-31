# ADR-0011: Project name

- Status: Accepted (name chosen by the founder, 2026-12-31)
- Date: 2026-12-31

## Context

The project began as "NEXUS". Several projects in the same field use that name. One page carries the title "Nexus — Trust Infrastructure for AI Agents", and the main npm names are taken. The list is in the [competitive analysis](../COMPETITIVE_ANALYSIS.md#name-conflicts).

## Decision

The project is called **BothSigned**: both organizations sign the same record.

## Availability on 2026-12-31

| Item | Result |
|---|---|
| npm `bothsigned`, PyPI `bothsigned`, GitHub `bothsigned` | Not in use |
| `bothsigned.dev`, `bothsigned.org` | Not registered |
| `bothsigned.com` | Registered by someone else on 2026-11-24. No working website |
| Web search for a company or product with this name | None found |
| Official trademark registers | **Not searched** |

This was a quick check, not legal clearance. Nothing has been registered yet.

## Alternatives

- PactProof: also looked free, but a US trademark filing exists for the reversed name, PROOFPACT.
- Cotally: too close to Cotality, a property-data company.
- CoSealed and AccordSeal: already have live websites.

## Consequences

- Packages use the `@bothsigned` scope. They stay private until the npm organization is registered.
- Signed data keeps the placeholder `https://task-record.invalid/v0/` until the project controls a domain, because signed type names are permanent.
- The name describes the agreement step well. It may suggest a document-signing app, so the tagline should mention AI agents.
- The research notes and the founder's original brief keep the old name as a historical record.

## Before going public

1. Get a professional trademark check, including who is behind `bothsigned.com`.
2. Register the domain, GitHub organization and npm organization.

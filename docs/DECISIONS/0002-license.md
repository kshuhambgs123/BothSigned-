# ADR-0002: Apache-2.0 for the core

- Status: Accepted (founder go-ahead for Phase 1, 2026-12-31)
- Date: 2026-12-31

## Context
The project aims for wide adoption, including by companies. A2A, Cedar, x402, AGNTCY and in-toto all use Apache-2.0.

## Decision
Apache-2.0 for all core code, including the server and dashboard. Contributions are signed off under the Developer Certificate of Origin, with no contributor license agreement.

## Alternatives
- MIT: simpler, but has no express patent grant.
- AGPL-3.0: discourages closed hosting, and also discourages many corporate users.
- BSL: not open source.

## Consequences
Anyone may host BothSigned commercially, including competitors. Without a contributor agreement, relicensing later would need every contributor's consent. That is a deliberate signal to the community, and hard to undo.

## Revisit when
Only before the first outside contribution.

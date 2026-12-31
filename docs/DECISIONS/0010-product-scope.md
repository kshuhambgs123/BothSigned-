# ADR-0010: Product scope

- Status: Accepted (founder go-ahead for Phase 1, 2026-12-31)
- Date: 2026-12-31

## Context
The brief describes nine backend modules at equal weight. [Research](../COMPETITIVE_ANALYSIS.md) shows that identity, registry, access and payments are served by large vendors and foundation projects, and that single-party signed receipts are crowded. We did not find an off-chain project covering agreed criteria, verdicts and disputes with both organizations' signatures.

## Options

| | A. Broad platform | B. Focused core (recommended) | C. Library only |
|---|---|---|---|
| What | All modules at full depth | All modules, but thin where standards exist and deep in evidence, verification and disputes | Evidence library, verifier and A2A extension; no server |
| For | Matches the brief literally | Keeps the end-to-end scenario; effort goes where BothSigned differs | Fastest to test; easiest to adopt |
| Against | Competes with Microsoft, AWS, Okta and Google on their ground | Still a large project | No tasks, grants, disputes workflow or dashboard |

## Decision
**B**, with C's library built first as part of Phase 1.

## Consequences
- All 14 steps in the brief's final objective remain possible.
- Identity and registry will look modest beside dedicated products, by design.
- If interviews show no demand, the project can fall back to C with little wasted work.

# ADR-0001: Modular monolith

- Status: Accepted (founder go-ahead for Phase 1, 2026-12-31)
- Date: 2026-12-31

## Context
There are nine backend modules, a small team and no load yet. A task touches identity, access, evidence and execution together, and those writes should succeed or fail as one.

## Decision
One NestJS codebase, run as an API process and a worker process. Each module owns its tables and exposes an interface. CI enforces dependency direction. The offline verifier and the evidence library do not depend on the server.

## Consequences
- Simple transactions, deployment and debugging.
- API and worker scale separately; individual modules do not.
- "Independently deployable modules" from the brief is a later option, not a first-release feature.

## Revisit when
Measurements show one module needs different scaling, or a module needs its own security boundary.

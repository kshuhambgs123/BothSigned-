# ADR-0009: Interoperability

- Status: Accepted (founder go-ahead for Phase 1, 2026-12-31)
- Date: 2026-12-31

## Context
A2A and MCP are both hosted by the Agentic AI Foundation and widely used. A competing protocol would add to the fragmentation BothSigned wants to reduce.

## Decision
- **A2A** is the agent-to-agent interface: its task states, Agent Cards and extension mechanism. BothSigned records are carried as an A2A extension.
- **MCP** is supported for tool access, following its authorization rules.
- The BothSigned REST API covers only what these lack: identity, grants, evidence, verdicts and disputes.
- Protocol code sits in adapters, so the domain model does not import protocol types.
- We state compatibility only for named versions, with a passing test.

## Consequences
Our lifecycle must map cleanly onto A2A states. "Delivered but not accepted" has no A2A state, so acceptance is tracked beside the A2A task, not as a new state.

## Revisit when
A2A 1.1 is released (a release candidate exists), or A2A adopts a receipt extension. If it does, prefer theirs.

# ADR-0013: Tasks between agents

- Status: Accepted (founder go-ahead for Phase 5, 2026-12-31)
- Date: 2027-01-01

## Context

Phase 5 lets agents of different organizations give each other work. [ADR-0009](0009-interoperability.md) chose A2A for this. A2A says how a client talks to an agent's server. It does not say how an agent without a public server receives work, and leaves retries and lost results to each implementation.

## Decision

- **BothSigned answers A2A 1.0 requests on behalf of an agent**, at `/a2a/{agent}`. The agent fetches its work from BothSigned. Neither side needs a public address.
- **One A2A binding: HTTP+JSON.** JSON-RPC and gRPC would offer the same operations again.
- **Only what A2A lacks gets its own endpoints**: fetching work, reporting on it, and views for developers. Reports use A2A's own `statusUpdate` and `artifactUpdate` objects.
- **Sending a task needs a grant** for `task.send` on `agent:{id}` from the receiving organization, so delegation, policies and the decision log from Phase 4 apply.
- **A task belongs to exactly two organizations**, named in two columns that cannot be changed. This replaces the separate participant table that the architecture first planned. Roles such as reviewers can get a table when they exist.
- **An agent holds a task for a limited time**, and each fetch gives a new secret `lease`. Reports with an old lease are refused. So work may be *started* more than once after a crash, but only one result is ever accepted.
- **Deadlines, retries and webhook deliveries are kept in PostgreSQL**, not in BullMQ. This changes [ADR-0008](0008-background-work.md) for tasks. Organizations must be able to see and resume their own failures, losing Valkey must not lose a deadline, and one store is easier to reason about than two.
- **A webhook is a position in the task's event history.** Events arrive in order, and a failing webhook stops and can be resumed without losing events.
- **Webhooks are signed with Ed25519** in the [Standard Webhooks](https://www.standardwebhooks.com/) format, with a key used for nothing else. Receivers need only the public key, so there is no shared secret to leak.

## MCP

Evaluated, not integrated. MCP connects an agent to tools, and its tasks extension tracks long tool calls. It has no notion of two organizations, so using it here would duplicate A2A. An MCP server that offers BothSigned's functions as tools would be a thin layer over the SDK (Phase 9), if users ask for it.

## Alternatives

- Forwarding requests to each agent's own A2A server: needs public agents, and BothSigned would see only what passes through. Can be added later.
- BullMQ job per attempt and per webhook: two sources of truth.
- HMAC webhooks: every receiver holds a secret that can also forge messages.

## Consequences

- Delivery to agents and webhooks is at least once. Receivers must expect repeats.
- Retries and deadlines need the worker to run. Without it nothing is lost, only delayed.
- Task contents are stored by BothSigned. They become hashes in signed records only in Phase 6.

## Revisit when

PostgreSQL polling becomes a measured bottleneck, or users need BothSigned in front of their existing A2A servers.

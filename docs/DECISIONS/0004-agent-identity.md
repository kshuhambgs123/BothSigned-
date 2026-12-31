# ADR-0004: Agent identity and authentication

- Status: Accepted (founder go-ahead for Phase 1, 2026-12-31)
- Date: 2026-12-31

## Context
Standards bodies are actively working on agent identity. Inventing a scheme would isolate BothSigned.

## Decision
- An agent has a stable URI identifier and one or more registered public keys.
- BothSigned never receives agents' private keys. Registration requires signing a challenge.
- Agents authenticate with a signed client assertion (`private_key_jwt`) and get a short-lived access token bound to a key with DPoP (RFC 9449).
- Delegated tokens follow RFC 8693. The claim layout follows the OAuth Actor Profile draft, marked experimental.
- Organizations can prove control of a domain. Records show whether they did.
- BothSigned's own keys sit behind a `Signer` interface: an encrypted local key first, then OpenBao and cloud key services.

## Alternatives
- API keys for agents: simple, but copying one is enough to impersonate the agent.
- Requiring SPIRE: strong, but too heavy for small self-hosted installs. Planned as an optional binding.
- DIDs as the primary identifier: DID 1.1 is not final. Can be added as an alias.

## Consequences
Clients must manage keys and DPoP proofs, so the SDK has to make that easy. Evolving drafts stay behind adapters.

## Revisit when
The OpenID AAuth or IETF AIMS work reaches a stable version.

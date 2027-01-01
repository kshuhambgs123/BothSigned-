# Protocol and Library Research

> As of 2026-12-31. Sources and confidence tags for every claim are in [research/](research/README.md). Unless marked otherwise, the version and status facts below come from a primary source.
> **BothSigned currently implements none of these.** We will claim compatibility only after passing an interoperability test, and will name the test and version.

**Adopt** = in the core. **Later** = planned adapter. **Watch** = track, no work. **Reject** = not using, with the reason.

## Agent interoperability

| Standard | State | Decision | Notes |
|---|---|---|---|
| [A2A](https://github.com/a2aproject/A2A) | v1.0.1 (2026-05-28), Apache-2.0, hosted by the Agentic AI Foundation (AAIF) | **Adopt** | Task lifecycle and Agent Cards. Card signing is optional, only the card is signed, and authorization is implementation-specific. TypeScript SDK `@a2a-js/sdk` 1.3.0 |
| [MCP](https://modelcontextprotocol.io/specification/latest) | Revision 2026-07-28, moving from MIT to Apache-2.0, AAIF | **Adopt for tool access** | Optional OAuth 2.1 resource-server model; now stateless. The SDK has had several token and cross-client advisories, so pin and track it |
| [MCP Registry](https://github.com/modelcontextprotocol/registry) | Preview | Later | Public servers only |
| [AGNTCY](https://github.com/agntcy) | OASF 1.2.0, Directory 1.9.2, Identity 0.0.26, Apache-2.0 | Later | Possible directory federation. Its AAIF proposal is still under review |
| [IBM/BeeAI ACP](https://github.com/i-am-bee/acp) | Archived, merged into A2A | Reject | No longer developed |
| [OpenTelemetry GenAI conventions](https://github.com/open-telemetry/semantic-conventions-genai) | v0.1.0 (2026-11-21), status Development | **Adopt, pinned** | For tracing only. Telemetry is not evidence |

## Identity and authorization

| Standard | State | Decision | Notes |
|---|---|---|---|
| [RFC 8693](https://www.rfc-editor.org/rfc/rfc8693.html) token exchange, [RFC 9449](https://www.rfc-editor.org/info/rfc9449) DPoP, [RFC 9396](https://www.rfc-editor.org/info/rfc9396) rich authorization requests | Proposed Standards | **Adopt** | RFC 8693 treats earlier actors in a chain as informational only, so BothSigned must enforce narrowing itself |
| [OAuth 2.1](https://datatracker.ietf.org/doc/draft-ietf-oauth-v2-1/) | Draft 18 | **Adopt its practices** | Not an RFC |
| [WIMSE AIMS](https://datatracker.ietf.org/doc/draft-ietf-wimse-aims/) | Working group draft 01 | **Adopt as a reference architecture** | Composes existing standards; defines no new protocol |
| [AuthZEN 1.0](https://openid.net/specs/authorization-api-1_0.html) | Final | **Adopt** | Shape of the decision API |
| [RFC 9421](https://www.rfc-editor.org/info/rfc9421) HTTP Message Signatures | Proposed Standard | **Adopt** | For signing outbound webhooks |
| [SPIFFE/SPIRE](https://spiffe.io/docs/latest/spiffe-about/overview/) | CNCF Graduated; SPIRE 1.17.0 | Later | Accept a SPIFFE ID as a workload binding; never require SPIRE |
| [RFC 10092](https://www.rfc-editor.org/info/rfc10092) cross-domain chaining | Proposed Standard, Dec 2026 | Later | For separate BothSigned deployments |
| [Web Bot Auth](https://datatracker.ietf.org/doc/draft-ietf-webbotauth-httpsig-protocol/) | Working group draft 01 | Later | Keep key directories compatible |
| [Verifiable Credentials 2.0](https://www.w3.org/TR/vc-data-model-2.0/) / [DID 1.1](https://www.w3.org/TR/did-1.1/) | Recommendation / Candidate Recommendation Draft | Later | Export format for portable reputation |
| OpenID4VC | Final (secondary source) | Later | Human and wallet credentials |
| [OpenID AAuth working group](https://openid.net/announcing-the-agent-auth-aauth-working-group/) | Announced 2026-11-24 | Watch | Overlaps with agent identity |
| [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004) | Draft | Later, optional | Would otherwise impose a chain dependency |
| GNAP ([RFC 9635](https://www.rfc-editor.org/info/rfc9635)) | Proposed Standard | Reject | The surrounding ecosystem, including MCP, uses OAuth |

## Evidence

| Standard | State | Decision | Notes |
|---|---|---|---|
| [DSSE 1.0.2](https://raw.githubusercontent.com/secure-systems-lab/dsse/master/protocol.md) | Stable, multiple signatures per envelope | **Adopt** | Signs exact bytes |
| [in-toto Statement v1](https://github.com/in-toto/attestation) | Framework v1.2, Apache-2.0 | **Adopt** | We define predicate types. No TypeScript bindings are listed |
| [RFC 8785](https://www.rfc-editor.org/info/rfc8785) JSON canonicalization | Informational | **Adopt for content hashes only** | |
| SCITT: [RFC 9943](https://www.rfc-editor.org/info/rfc9943), [9942](https://www.rfc-editor.org/info/rfc9942), [10103](https://www.rfc-editor.org/info/rfc10103) | Published 2026 | Later | External transparency service |
| [Rekor v2](https://blog.sigstore.dev/rekor-v2-ga/), [Tessera](https://github.com/transparency-dev/tessera) | Released | Later | Candidates for anchoring checkpoints |
| [RFC 3161](https://www.rfc-editor.org/info/rfc3161) timestamps | Proposed Standard | Later | Optional independent time source |
| [Agent Action Capsule](https://datatracker.ietf.org/doc/draft-mih-scitt-agent-action-capsule/) | Individual draft 07 | Evaluated in Phase 6: not a base ([ADR-0014](DECISIONS/0014-evidence-and-verification.md)) | Closest existing format for per-action records |
| [TRACE](https://github.com/agentrust-io/trace-spec) | v0.2, pre-ratification | Evaluated in Phase 6: not a base ([ADR-0014](DECISIONS/0014-evidence-and-verification.md)) | Attachable as runtime evidence. TypeScript support is unresolved: the announcement mentions a verifier, but the README lists only Python |
| [IETF AUDIT](https://datatracker.ietf.org/doc/draft-kuehlewind-audit-architecture/) | BoF approved, not chartered | Watch closely | Align vocabulary |
| Other individual receipt drafts | Not adopted by any working group | Reject as a base format | |

## Payments

| Protocol | State | Decision |
|---|---|---|
| [Stripe](https://docs.stripe.com/webhooks) | Sandboxes available; HMAC-signed webhooks | **Adopt as first adapter** (Phase 8) |
| [x402](https://github.com/x402-foundation/x402) | v2, Apache-2.0, Linux Foundation, TypeScript packages, testnets | Later, testnet first |
| [AP2](https://ap2-protocol.org/ap2/specification/) | v0.2, donated to the FIDO Alliance; only a Python SDK seen | Later; attach mandates as evidence |
| [ACP](https://github.com/agentic-commerce-protocol/agentic-commerce-protocol), [UCP](https://ucp.dev/), [Visa TAP](https://github.com/visa/trusted-agent-protocol) | Various | Watch |

A Stripe webhook is authenticated with a shared secret, so it proves nothing to a third party. BothSigned will record it as something BothSigned observed.

## Checked by running code

Run on 2026-12-31 with Node 24.11.1, in a throwaway script outside this repository:

| Assumption | Result |
|---|---|
| `jose` 6.3.1 signs and verifies with the `Ed25519` algorithm name, and with ES256 | Works |
| DSSE signing with `node:crypto` Ed25519 detects a changed payload | Works |
| `@cedar-policy/cedar-wasm` 4.16.0 evaluates in-process: allow, expired grant, missing scope | Correct decisions |

## Still open

- NestJS 12 on Node 26.
- BullMQ on Valkey 9 (its CI covers Valkey 8), and the maturity of BullMQ's PostgreSQL backend.
- Whether the Python and JavaScript A2A SDKs canonicalize signed cards identically.
- Maturity of TypeScript libraries for SCITT.
- did:web and did:key specification status.

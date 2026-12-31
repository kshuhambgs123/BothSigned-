# Competitive Analysis

> Researched 2026-12-31 in a single pass. Star counts and dates are from the GitHub API that day. Per-claim sources and confidence tags are in [research/competitors.md](research/competitors.md).
> "Not found" means not found in this search. It is not proof that nothing exists.

## Summary

- **Most of the original module list already exists.** Identity, registry, authorization, payments and single-party signed audit logs each have several strong implementations, many of them open source or foundation-backed.
- **We did not find a self-hostable, off-chain project that ties together** agreed acceptance criteria, a signed verification verdict and a dispute record, all countersigned by two organizations.
- **The gap may exist because demand is thin.** That has to be tested with users.
- **The original name, NEXUS, was already used in this field**, including an identical tagline. The project is now called BothSigned.

## Closest open-source projects

| Project | License | Stars | What it covers | What we did not find in it |
|---|---|---|---|---|
| [A2A](https://github.com/a2aproject/A2A) | Apache-2.0 | 27,142 | Task states, artifacts, optionally signed Agent Cards | Signed tasks or results, verdicts, disputes |
| [Microsoft Agent Governance Toolkit](https://github.com/microsoft/agent-governance-toolkit) | MIT | 6,884 | Policy, identity, delegation chains, Merkle audit, trust scoring, sandboxing, TypeScript SDK | Agreed criteria, deliverable verification, disputes, countersigned records (README does not mention them) |
| [Agent Name Service](https://github.com/agentnameservice/ans) | Apache-2.0 | 84 | Naming, registry, transparency log | Task evidence and outcomes |
| [AGNTCY Directory](https://github.com/agntcy/dir) and [Identity](https://github.com/agntcy/identity) | Apache-2.0 | 219 / 112 | Discovery, schemas, verifiable-credential badges | Execution evidence and outcomes |
| [KYA-OS](https://github.com/decentralized-identity/kya-os-mcp) (formerly MCP-I) | MIT | 37 | DIDs, delegation, revocation, signed proofs, in TypeScript | Task outcomes, disputes |
| [Agent Action Capsule](https://github.com/action-state-group/agent-action-capsule) | BSD-3-Clause / Apache-2.0 | not collected | Signed per-action records, cross-party evidence requests, offline verification | States that it does not cover authorization, disputes or reputation |
| [TRACE](https://github.com/agentrust-io/trace-spec) (Linux Foundation) | Community Spec 1.0; code Apache-2.0 | not collected | Signed record of an agent run and its runtime | Acceptance, disputes, reputation; does not judge output correctness |
| [Obsigna](https://github.com/agent-receipts/obsigna), [Treeship](https://github.com/zerkerlabs/treeship), [ScopeBlind](https://github.com/ScopeBlind/scopeblind-gateway) | Apache-2.0 / MIT | 10 to 23 | Signed, chained agent receipts | Agreed criteria, verdicts, disputes |
| [Agent Exchange](https://github.com/open-experiments/agent-exchange) | MIT | 358 | Registry, bids, settlement | Outcome verification is listed as planned |
| [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004) and [ERC-8183](https://eips.ethereum.org/EIPS/eip-8183) | Draft EIPs | n/a | On-chain identity, reputation, escrow with an evaluator | Requires a chain; ERC-8183 excludes dispute resolution |

## Commercial products

| Vendor | Covers | Confidence |
|---|---|---|
| [Microsoft Entra Agent ID](https://learn.microsoft.com/en-us/entra/agent-id/what-is-microsoft-entra-agent-id) | Identity, registry, access | Verified |
| [Okta for AI Agents](https://www.okta.com/es-es/blog/ai/okta-for-ai-agents-general-availability/) | Identity, registry, access | Verified |
| [AWS Bedrock AgentCore](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry.html) | Identity, gateway, policy, registry, evaluations, payments | Registry verified; some dates secondary |
| [Google agent platform](https://docs.cloud.google.com/gemini-enterprise-agent-platform/govern) | Identity, registry, gateway, policy | Verified; release status secondary |
| Keycard, Aembit | Delegated access | Verified from articles |
| [Skyfire](https://skyfire.xyz), Kite | Identity with payments | Skyfire verified; Kite secondary |
| [Kleros](https://kleros.io) | On-chain disputes, including for agents | Homepage verified; details secondary |

## Coverage

● substantive, ◐ partial, blank none seen. These cells are our reading of public pages, not a feature audit.

| | Identity | Registry | Access | Task | Evidence | Verification | Reputation | Dispute | Payment |
|---|---|---|---|---|---|---|---|---|---|
| Entra / Okta | ● | ● | ● | | ◐ | | | | |
| AWS AgentCore | ● | ● | ● | ◐ | ◐ | ◐ | | | ● |
| Google | ● | ● | ● | ◐ | ◐ | | | | |
| Microsoft toolkit | ● | ◐ | ● | | ● | | ◐ | | |
| ANS / AGNTCY | ● | ● | ◐ | | ◐ | | ◐ | | |
| A2A | ◐ | ◐ | | ● | | | | | |
| KYA-OS | ● | | ● | | ● | | | | |
| Capsule / TRACE / receipts | ◐ | | ◐ | | ● | | | | |
| ERC-8004 + 8183 | ● | ● | | ◐ | ◐ | ◐ | ● | | ◐ |
| Kleros | | | | | ◐ | ◐ | | ● | ◐ |
| x402 / AP2 | ◐ | | ◐ | | ◐ | | | | ● |

## What this means module by module

| Module | Finding | Approach |
|---|---|---|
| Identity | Commoditized | Thin: key registry and lifecycle on OAuth standards |
| Registry | Commoditized | Thin: store and serve A2A Agent Cards; federate later |
| Access | Engines are commoditized; enforcing that delegated grants only narrow is less settled | Use Cedar; build grant issuance and narrowing |
| Execution | A2A defines the lifecycle | Implement A2A; do not define a new protocol |
| Evidence | Single-party receipts are crowded | Build the **two-party task record** |
| Verification | Gap | **Build** |
| Dispute | Gap off-chain | **Build**, as a record and a workflow, not as arbitration |
| Trust | Many scores, weak inputs | Build facts first; no single score |
| Exchange | Commoditized | Adapters only; never hold funds |

## Threats to this position

1. **The window is closing.** An open A2A proposal, [#2483](https://github.com/a2aproject/A2A/issues/2483) (2026-11-19), sketches bilateral receipts and a minimal dispute record. We saw no maintainer response. Its body does not define acceptance criteria or a verdict; both came up only in comments.
2. **Foundations are organizing.** The Agentic AI Foundation has approved an [Attestation & Evidence working group](https://github.com/aaif/wg-attestation-and-evidence), and the IETF has approved an [AUDIT BoF](https://datatracker.ietf.org/doc/bofreq-kuhlewind-audit-agent-use-of-delegation-and-interaction-traceability/).
3. **Demand is unproven.** An [ERC-8004 study](https://arxiv.org/abs/2606.26028) reports that only 3 to 15% of registrations, depending on the chain, had a valid file with a live endpoint.
4. **Reputation is easy to game.** The same study found coordinated Sybil behavior in 59 to 91% of reviewers.
5. **Two-sided adoption is hard.** A countersigned record needs both parties. The product must also be useful to one side alone.

## Name conflicts

These are the conflicts that led the project to drop its original name, NEXUS.

| Conflict | Confidence |
|---|---|
| [gonzih.github.io](https://gonzih.github.io/): page titled "Nexus — Trust Infrastructure for AI Agents" | Verified, title only |
| [Nexus Router](https://github.com/grafbase/nexus) (Grafbase): "Govern & Secure your AI" | Verified |
| [timmeck/nexus](https://github.com/timmeck/nexus): agent verification, escrow and slashing | Verified |
| [Temporal Nexus](https://docs.temporal.io/nexus), [SecurEnds Nexus AI Security](https://www.securends.com/nexus-ai-security/), Cognizant AI Nexus | Verified |
| npm `nexus`, `nexus-sdk` and the `@nexus` scope; PyPI `nexus` | Verified as taken |
| Trademarks: Sonatype NEXUS, NEXUS TI, UK "NEXUS AI" | Secondary; official registers not searched |

See [ADR-0011](DECISIONS/0011-project-name.md).

## Not checked

Virtuals ACP, the NANDA repository, Kite's code and license, official trademark registers, domains and social handles.

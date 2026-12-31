# NEXUS Phase 0 research: interoperability protocols (as of 2026-12-31)

Tags: VERIFIED = primary source opened; SECONDARY = secondary source / search snippet only; UNVERIFIED = not confirmed.
"Inference" = my analysis, not a statement in the source.

## 1. MCP (Model Context Protocol)
- VERIFIED Current spec revision 2026-07-28 (previous 2025-11-25). https://modelcontextprotocol.io/specification/latest ; https://github.com/modelcontextprotocol/modelcontextprotocol/releases
- VERIFIED Changes: protocol sessions and initialize handshake removed (stateless, per-request capabilities); server/discover; Tasks moved to extension; multi round-trip requests replace server-initiated requests; Roots/Sampling/Logging deprecated; DCR deprecated in favour of Client ID Metadata Documents; OTel trace context keys (traceparent etc.) documented in _meta; 12-month minimum deprecation window. https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/changelog.mdx
- VERIFIED Authorization: OPTIONAL; HTTP transports only (stdio takes creds from environment); MCP server = OAuth 2.1 resource server; MUST implement RFC 9728; clients MUST send RFC 8707 resource; servers MUST validate audience and MUST NOT pass tokens through; iss validation (RFC 9207). Authorization server implementation is out of scope. https://github.com/modelcontextprotocol/modelcontextprotocol/tree/main/docs/specification/2026-07-28/basic/authorization
- VERIFIED Auth extensions: stable = Enterprise-Managed Authorization, OAuth Client Credentials; experimental = DPoP profile, Workload Identity Federation. https://github.com/modelcontextprotocol/ext-auth
- VERIFIED Tasks extension (io.modelcontextprotocol/tasks) 2026-07-28 schema "Stable". States: working, input_required, completed, failed, cancelled. Cancellation cooperative. https://github.com/modelcontextprotocol/ext-tasks ; https://modelcontextprotocol.io/extensions/tasks/overview.md
- VERIFIED License: transitioning MIT -> Apache-2.0 (new code/spec Apache-2.0, unrelicensed older contributions stay MIT, docs CC-BY-4.0). https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/LICENSE
- VERIFIED Governance: Lead Maintainers (BDFL) > Core Maintainers > Maintainers. https://modelcontextprotocol.io/community/governance . Hosted by AAIF (Linux Foundation) since 2025-12-09. https://www.linuxfoundation.org/press/linux-foundation-announces-the-formation-of-the-agentic-ai-foundation
- VERIFIED Registry: official site says PREVIEW (breaking changes/data resets possible); API v0.1 frozen since 2025-10-24; release v1.8.63 (2026-12-30). Namespace ownership via GitHub OAuth/OIDC, DNS, HTTP. Public servers only, no private. Metadata "deliberately unopinionated"; curation/ratings left to aggregators. Experimental AI Catalog endpoint (disabled by default) does not contact remote servers or verify ownership of their URLs. https://github.com/modelcontextprotocol/registry ; https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/about.mdx
- VERIFIED TS SDK: v2 stable (@modelcontextprotocol/server + /client, 2.6.0, Apache-2.0, released 2026-12-17); v1 @modelcontextprotocol/sdk 1.32.3 (MIT) maintenance for >=6 months after 2026-07-27. https://github.com/modelcontextprotocol/typescript-sdk ; https://www.npmjs.com/package/@modelcontextprotocol/server
- VERIFIED SDK advisories 2025-12..2026-10 incl. High: GHSA-6qxp-vccf-f47h (creds to server-chosen auth server), GHSA-22jm-h49p-29qw (experimental tasks not bound to session), GHSA-jm63-cq47-j5jp and GHSA-345p-7cg4-v4c7 (cross-client leakage); Moderate GHSA-rvq5-wwqv-78pq (bearer auth accepted tokens for another service). https://github.com/modelcontextprotocol/typescript-sdk/security/advisories
- VERIFIED Spec says it cannot enforce its security principles at protocol level; tool descriptions/annotations untrusted unless from trusted server. https://modelcontextprotocol.io/specification/latest
- SECONDARY NSA guidance on MCP security (not opened) https://www.nsa.gov/Portals/75/documents/Cybersecurity/CSI_MCP_SECURITY.pdf ; tool poisoning survey https://labs.cloudsecurityalliance.org/research/csa-research-note-mcp-tool-poisoning-auto-execution-20260701/
- Gaps (inference from spec index/changelog): no signed requests/results, execution receipts, agent identity beyond self-reported clientInfo/serverInfo + OAuth, delegation chains, reputation, disputes.

## 2. A2A (Agent2Agent)
- VERIFIED Latest spec release v1.0.1 (2026-05-28); v1.0.0 2026-03-12. https://github.com/a2aproject/A2A/releases
- VERIFIED License Apache-2.0. https://github.com/a2aproject/A2A
- VERIFIED Joined AAIF as hosted project, announced 2026-08-17. https://aaif.io/blog/a2a-joins-aaif . Technical Steering Committee 9 seats: Google, Microsoft, Cisco, AWS, Salesforce, ServiceNow, SAP, IBM, Bloomberg (GOVERNANCE.md text may predate AAIF move). https://github.com/a2aproject/A2A/blob/main/GOVERNANCE.md
- VERIFIED Agent Card at /.well-known/agent-card.json; registries/catalogs and direct config also allowed; no registry API defined in spec (inference from section list). https://github.com/a2aproject/A2A/blob/v1.0.1/docs/specification.md (§8)
- VERIFIED Signing (§8.4): MAY sign; JWS (RFC 7515) over JCS (RFC 8785) canonical card excluding signatures; header alg,kid required, jku optional; clients verifying MUST follow steps; SHOULD verify at least one. Inference: signing optional, trust anchor unspecified (a jku from the card itself is attacker-controllable unless allow-listed); only the card is signed, not messages, tasks or artifacts (a2a.proto has signatures only on AgentCard).
- VERIFIED Task states: see https://github.com/a2aproject/A2A/blob/v1.0.1/specification/a2a.proto (SUBMITTED, WORKING, COMPLETED, FAILED, CANCELED, INPUT_REQUIRED, REJECTED, AUTH_REQUIRED). Operations: send, stream, get, list, cancel, subscribe, push config, extended card. Bindings JSON-RPC, gRPC, HTTP+JSON.
- VERIFIED Auth: credentials obtained out of band; server MUST authenticate; authorization "implementation-specific"; audit trails only SHOULD (§13.4). In-task auth may chain across agents; in-band credentials exposed to every hop. Spec has no occurrence of reputation/dispute/non-repudiation.
- VERIFIED TS SDK @a2a-js/sdk 1.3.0 (2026-09-29), Apache-2.0, implements spec v1.0, v0.3 compat layer, Postgres/MySQL/SQLite/D1 task stores, card sign/verify helpers. https://github.com/a2aproject/a2a-js
- VERIFIED Advisories (Java SDK): CVE-2026-142558 cross-agent bearer credential disclosure via Agent Card scheme-name collision (2026-12-18); push-notification SSRF bypasses CVE-2026-136865, -154264. https://github.com/a2aproject/a2a-java/security/advisories . a2a-js listed none via GitHub API.
- SECONDARY Agent card poisoning (prompt injection via description/skills) https://arxiv.org/pdf/2611.18887 ; https://www.keysight.com/blogs/en/tech/nwvs/2026/03/12/agent-card-poisoning
- UNVERIFIED claim that a2a-python and a2a-js canonicalize signed cards differently (https://0523.tw/en/ai-answers/a2a-protocol) - worth an interop test. UNVERIFIED claim of "v1.2" (not in GitHub releases).

## 3. AGNTCY
- VERIFIED Components and latest releases (GitHub): OASF v1.2.0 (2026-12-17); Directory v1.9.2 (2026-11-25; npm agntcy-dir 1.9.3); SLIM v3.6.1 (2026-12-21); identity v0.0.26 (2026-09-29); identity-service v0.0.75 (2026-12-14). All Apache-2.0. https://github.com/agntcy/oasf https://github.com/agntcy/dir https://github.com/agntcy/slim https://github.com/agntcy/identity https://github.com/agntcy/identity-service
- VERIFIED OASF: record schema/taxonomy, OCSF-inspired. dir: P2P/DHT discovery, signed records, verifiable claims. SLIM: transport for A2A/MCP with MLS end-to-end encryption. Identity: IDs + Verifiable Credential "agent badges", DIDs/IdP IDs; identity-service adds TBAC policies. Identity spec API is v1alpha1 https://spec.identity.agntcy.org/
- VERIFIED TS: Directory JS/TS SDK (Node only) https://github.com/agntcy/dir-sdk-javascript ; slim-a2a-node repo exists. Identity TS SDK: UNVERIFIED (not found/not checked).
- VERIFIED AAIF hosting proposal #57 OPEN, "Under Review"; TC asked (2026-12-16) for a unified view of registry overlap with proposals #29,#59,#75. So NOT an AAIF project. https://github.com/aaif/project-proposals/issues/57
- SECONDARY Under Linux Foundation since 2025-07-29. https://safeguard.sh/resources/blog/agntcy-explained-agent-directory-oasf-slim-and-agent-identity-under-the-linux-foundation
- VERIFIED older repos acp-sdk/acp-spec and workflow-srv archived (org listing).
- Gaps (inference): record signing/identity/transport/observability, but no execution evidence, outcome verification, reputation or disputes.

## 4. IBM/BeeAI ACP
- VERIFIED Repo archived; README: "ACP is now part of A2A under the Linux Foundation", migration guide. Last release v1.0.3 2025-08-21; last push 2025-08-25. Apache-2.0. https://github.com/i-am-bee/acp ; https://github.com/orgs/i-am-bee/discussions/5 (linked, not opened). Do not build on it.
- Name collision: "Agent Client Protocol (ACP)" is a different project (AAIF proposal #1, TC approved, GB vote pending) https://github.com/aaif/project-proposals/issues/1

## 5. OpenTelemetry GenAI conventions
- VERIFIED Moved to own repo; first release v0.1.0 (2026-11-21), breaking changes, depends on semconv v1.45.0. Status: Development for GenAI, agent invocation, tool execution, MCP and A2A spans. Schema URL is "-dev". Apache-2.0. https://github.com/open-telemetry/semantic-conventions-genai ; .../releases/tag/v0.1.0 ; .../blob/main/docs/README.md
- VERIFIED @opentelemetry/semantic-conventions 1.45.0 (npm). Whether it exports gen_ai constants usable for the new repo: UNVERIFIED.
- Gaps (inference): telemetry is mutable, unsigned, sampled; not evidence. Use for correlation (trace IDs in evidence records), pin version.

## 6. 2026 newcomers / consolidation
- VERIFIED AAIF 10 hosted projects as of 2026-10-22: A2A, Agent Router, agentgateway, AGENTS.md, goose, MCP, Agent Skills, Open Responses, OpenEnv, OpenSandbox. https://www.linuxfoundation.org/press/agentic-ai-foundation-announces-four-new-projects-agent-skills-open-responses-openenv-and-opensandbox (later approvals e.g. Agent Plugins #56 closed "Approved")
- VERIFIED AAIF Identity & Trust WG (charter approved 2026-05-12): identity, delegation, authorization, cross-org trust, discovery metadata; not a standards body. https://github.com/aaif/wg-identity-and-trust/blob/main/charter.md
- VERIFIED AAIF Attestation & Evidence WG approved Dec 2026, charter drafting; guidance not specs; out of scope: scoring/ranking of agents, foundation ledger, certification. https://github.com/aaif/wg-attestation-and-evidence ; https://github.com/aaif/working-group-proposals/issues/6
- VERIFIED TRACE: LF project announced 2026-08-25 (OPAQUE contribution; AMD, Intel, Microsoft, TII): signed runtime evidence record for agent runs (EAT/RATS/SCITT/JCS), TS verifier. https://www.linuxfoundation.org/press/linux-foundation-welcomes-trace-to-advance-verifiable-runtime-evidence-for-ai-workloads ; AAIF proposal #42 under review https://github.com/aaif/project-proposals/issues/42
- VERIFIED (as a proposal; claims self-reported) Agent Action Capsule, AAIF #80 (2026-12-08, under review): signed per-action records, cross-party evidence request protocol with MCP/A2A bindings, offline verification. DIRECT OVERLAP with NEXUS evidence/disputes. https://github.com/aaif/project-proposals/issues/80
- VERIFIED (proposal) Agent Network Protocol, AAIF #46: did:wba identity + discovery. https://github.com/aaif/project-proposals/issues/46
- VERIFIED AP2 v0.2 donated to FIDO Alliance 2026-04-28, with Mastercard Verifiable Intent. https://blog.google/products-and-platforms/platforms/google-pay/agent-payments-protocol-fido-alliance/
- VERIFIED x402 Foundation (LF) operational 2026-07-14, 40 members. https://www.linuxfoundation.org/press/linux-foundation-announces-operational-launch-of-x402-foundation-to-standardize-internet-native-payments-for-ai-agents-and-applications
- VERIFIED NIST AI Agent Standards Initiative (page created 2026-02-17): agent authentication/identity research; NCCoE concept paper. https://www.nist.gov/artificial-intelligence/ai-agent-standards-initiative
- SECONDARY IETF: WIMSE/OAuth main vehicles; agent identity drafts mostly individual, e.g. https://datatracker.ietf.org/doc/html/draft-klrc-aiagent-auth-02 ; W3C Agent Identity Registry Protocol CG (April 2026) https://www.w3.org/groups/cg/agent-identity/
- Not covered here: ERC-8004, SPIFFE, OpenID (assumed other researchers).

## Implications (inference / recommendation)
- Adopt: A2A v1.0.1 for agent-to-agent task interface + Agent Card; MCP 2026-07-28 for tools; OAuth 2.1 profile; JWS+JCS (same as A2A cards, TRACE) for signing; OTel trace IDs for correlation.
- Don't build: new transport, new task protocol, new capability schema, new identity scheme.
- "Signed evidence" alone is no longer a differentiator (TRACE, Agent Action Capsule). More open: a self-hostable integrated control plane: policy/authorization decisions + evidence capture bound to task lifecycle + outcome verification + disputes + reputation derived from verifiable records. Survey was not exhaustive; do not claim "nobody does this".

# NEXUS Phase 0: competitive research notes (2026-12-31)

## Method and confidence
- VERIFIED: I opened the page/API in this session. WebFetch returns a model-made digest of the page, so re-check load-bearing wording before quoting it.
- SECONDARY: from a search-result digest or third-party article; primary page not opened.
- UNVERIFIED: not confirmed.
- GitHub stars/dates: GitHub search API (unauthenticated) 2026-12-31. Releases: `releases.atom`. "push" = last push to any branch (may be a bot).
- Stars are not adoption.
- Not checked: Virtuals ACP, Visa Trusted Agent Protocol, NANDA repo, Kite code/license, USPTO/EUIPO databases, domains, social handles. justia, npmjs.com/org and trademarkelite refused fetches (403).

Module codes: ID identity, REG registry/discovery, AZ authz/delegation, TASK execution tracking, EVID signed evidence, VER outcome verification, REP reputation, DISP disputes, PAY payments, SDK = TypeScript SDK, SH = self-host.

## A. Open source (repo metadata VERIFIED)
| Project | Repo | License | Stars | Created / push | Latest release | Covers | SH |
|---|---|---|---|---|---|---|---|
| A2A | github.com/a2aproject/A2A | Apache-2.0 | 27142 | 2025-03 / 12-16 | v1.0.1 05-28; v1.1.0-rc 10-29 | TASK (states, artifacts), signed Agent Cards; SDK a2a-js 670★ | spec |
| Microsoft Agent Governance Toolkit | github.com/microsoft/agent-governance-toolkit | MIT | 6884 | 2026-03 / 12-29 | v5.0.0 07-27 | ID (DID/SPIFFE), AZ+delegation chains, EVID (Merkle audit), trust scoring, TS SDK | yes (Docker) |
| agentgateway | github.com/agentgateway/agentgateway | Apache-2.0 | 7163 | 2025-03 / 12-31 | v1.9.0 12-30 | gateway/policy for MCP & A2A (feature page not opened) | yes |
| MCP Registry (official) | github.com/modelcontextprotocol/registry | Apache-2.0/MIT transition | 7619 | 2025-02 / 12-30 | v1.8.63 12-30 | REG for MCP servers, namespace verification via GitHub/DNS/HTTP. Still preview | yes |
| x402 | github.com/x402-foundation/x402 | Apache-2.0 | 6893 | 2025-02 / 12-31 | 12-21 pkgs | PAY, TS | yes |
| IBM ContextForge | github.com/IBM/mcp-context-forge | Apache-2.0 | 5110 | 2025-05 / 12-31 | v1.1.4 12-22 | gateway, REG, A2A, RBAC | yes |
| AP2 (donated to FIDO 04-29) | github.com/google-agentic-commerce/AP2 | Apache-2.0 | 3315 | 2025-05 / 06-17 | v0.2.0 04-28 | PAY mandates/consent | spec |
| SPIRE | github.com/spiffe/spire | Apache-2.0 | 2697 | 2017 / 12-30 | n/c | ID (workload) | yes |
| mcp-gateway-registry | github.com/agentic-community/mcp-gateway-registry | Apache-2.0 | 1113 | 2025-05 / 12-30 | 1.41.0 12-19 | REG (A2A, MCP), OAuth AZ, audit | yes |
| agentregistry | github.com/agentregistry-dev/agentregistry | Apache-2.0 | 573 | 2025-10 / 12-28 | v0.5.0 12-08 | REG | yes |
| Grafbase Nexus (name clash) | github.com/grafbase/nexus | MPL-2.0 | 440 (page) | n/c | 0.6.0 2025-09-29 | MCP/LLM router, auth | yes |
| Agent Exchange | github.com/open-experiments/agent-exchange | MIT | 358 | 2025-12 / 12-23 | n/c | REG, TASK/bids, trust broker, settlement. Outcome verification "planned"; several parts stubbed | yes |
| AGNTCY Directory | github.com/agntcy/dir | Apache-2.0 | 219 | 2025-02 / 12-30 | v1.9.2 11-25 | REG/discovery | yes |
| AGNTCY Identity / Identity Service | github.com/agntcy/identity(-service) | Apache-2.0 | 112 / 67 | 2025 / 10-07, 12-14 | v0.0.26 09-29; v0.0.75 12-14 | ID badges, task-based AC (needs OIDC IdP) | yes |
| Agent Name Service (LF, launched 11-10) | github.com/agentnameservice/ans | Apache-2.0 | 84 (spec 40) | 2026-05 / 12-17 | v0.2.1 12-04 | ID, REG, DNS naming, SCITT transparency log | yes |
| ANS agent-trust-discovery | github.com/agentnameservice/agent-trust-discovery | Apache-2.0 | 9 | 2026-07 / 12-21 | n/c | trust score (reference impl; 3 of 5 dimensions return 0) | yes |
| ERC-8004 contracts (draft EIP) | github.com/erc-8004/erc-8004-contracts | none detected | 247 | 2025-10 / 08-15 | n/c | ID, REG, REP, validation (on-chain) | chain |
| ERC-8183 (draft) | github.com/erc-8183/base-contracts | MIT | 11 | 2026-03 / 06-30 | n/c | escrow + evaluator; spec: no dispute resolution | chain |
| Composio | github.com/ComposioHQ/composio | MIT (repo) | 31833 | 2024-02 / 12-31 | n/c | tool auth, action records; platform self-host = Enterprise | ent. |
| Arcade MCP | github.com/ArcadeAI/arcade-mcp | MIT (repo) | 1129 | 2024-04 / 12-30 | n/c | tool AZ; runtime self-host via Helm (core license not stated) | yes |
| KYA-OS (ex MCP-I, DIF) | github.com/decentralized-identity/kya-os-mcp | MIT | 37 | 2026-03 / 12-30 | v1.33.0 12-30 | ID (DID), VC delegation, revocation, signed request/response proofs, audit ledger; TS | yes |
| Grantex | github.com/mishrasanjeev/grantex | SDKs Apache-2.0; server source-available (Orchestrum personal-use) | 34 | 2026-02 / 12-29 | n/c | ID, AZ delegation, revocation, audit, x402 | restricted |
| sigstore-a2a | github.com/sigstore/sigstore-a2a | Apache-2.0 | 27 | 2025-07 / 12-28 | n/c | Agent Card signing | - |
| Obsigna / Agent Receipts | github.com/agent-receipts/obsigna | Apache-2.0 (spec MIT) | 23 | 2026-04 / 12-30 | 0.32.0 11-29 | EVID: signed chained receipts, Go/TS/Py, MCP proxy | yes |
| Treeship | github.com/zerkerlabs/treeship | Apache-2.0 | 15 | 2026-02 / 12-12 | v0.32.0 10-29 | EVID (Merkle), approvals, capability cards, TS | yes |
| ScopeBlind gateway | github.com/ScopeBlind/scopeblind-gateway | MIT | 10 | 2026-03 / 11-22 | n/c | EVID + Cedar policy (IETF individual draft) | yes |
| a2a-registry | github.com/prassanna-ravishankar/a2a-registry | MIT | 28 | 2025-08 / 12-25 | n/c | public A2A directory | yes |
| Smaller receipts: actionproof (0★), verdictlog (0★), lacre/provenant (not returned by API) | github.com/Burakfenerci5/actionproof ; Patil1707/verdictlog | MIT/Apache | 0 | 2026 | - | EVID | yes |
| Smaller all-in-one: Fishman-free/agenttrust (5★), XPRNetwork/xpr-agents (5★), nexusweb3dev (0★), ballast-agent (0★), MNKIAgentOS/agent-trust (1★), agentstacktech (0★) | | MIT/Apache/none | <10 | 2026 | - | ID/REP/escrow/DISP, mostly on-chain | - |
| Sello (paper + code, not inspected) | github.com/juanfiguera/sello ; arxiv.org/abs/2606.04193 | unknown | n/c | 2026 | - | receiver-signed receipts + witness log | - |

## B. Commercial (all proprietary unless noted)
| Vendor | What | Status / confidence | Covers | SH |
|---|---|---|---|---|
| Microsoft Entra Agent ID | agent identities, conditional access, governance, logs; third-party agents | VERIFIED page learn.microsoft.com/en-us/entra/agent-id/what-is-microsoft-entra-agent-id ; extended security needs M365 E7 / Agent 365 | ID, REG, AZ | no |
| Okta for AI Agents | agent directory, short-lived tokens, shadow discovery, certification, kill switch | VERIFIED GA 2026-04-30 okta.com/es-es/blog/ai/okta-for-ai-agents-general-availability/ | ID, REG, AZ | no |
| Auth0 for AI Agents | agent authn/z | VERIFIED marketing auth0.com/ai ; feature-level GA UNVERIFIED | ID, AZ, TS SDK (auth0-ai-js Apache-2.0) | no |
| AWS Bedrock AgentCore | Identity, Gateway, Policy, Evaluations, Registry (with cross-org public discovery), Payments | Registry doc VERIFIED docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry.html ; Payments GA headline VERIFIED; dates SECONDARY (GA core 2025-10-13, Payments 2026-08-18) | ID, REG, AZ, VER (quality evals), PAY | no |
| Google Gemini Enterprise Agent Platform | SPIFFE Agent Identity, Registry, Gateway, policies | VERIFIED docs.cloud.google.com/gemini-enterprise-agent-platform/govern ; GA SECONDARY | ID, REG, AZ | no |
| Cloudflare | Web Bot Auth/signed agents, Wallets (handles live, payments "soon" as of 08-04), x402 Monetization Gateway beta | Wallets VERIFIED blog.cloudflare.com/wallets/ ; rest SECONDARY | ID, PAY | no |
| Keycard | per-agent identity, token-exchange delegation, TS/Py SDKs | VERIFIED article helpnetsecurity.com/2026/05/15/keycard-for-multi-agent-apps/ ; SDK repo keycardai/typescript-sdk MIT 4★ | ID, AZ, audit | not stated |
| Aembit IAM for Agentic AI | MCP authz server + gateway, blended identity | VERIFIED GA 2026-04-09 securityboulevard.com/2026/04/aembit-iam-for-agentic-ai-is-now-generally-available/ | ID, AZ, audit | hybrid |
| Skyfire | KYA tokens + payments (KYAPay) | VERIFIED skyfire.xyz | ID, PAY | no |
| Kite | chain + Agent Passport, spend limits | SECONDARY (sponsored release 2026-04-30) | ID, PAY, AZ limits | no |
| Socure Agent Intelligence | agent detection GA; TrustScore beta; verifiable Agent Credential Q1 2027 | VERIFIED article helpnetsecurity.com/2026/10/27/socure-agent-intelligence/ | ID, REP-like score | no |
| Vouched | Agent Checkpoint; donated MCP-I to DIF | SECONDARY | ID, AZ | n/c |
| Kleros | agent verification, payment protection, dispute settlement (ai.kleros.io) | VERIFIED homepage kleros.io ; details SECONDARY | DISP, escrow | chain |
| Internet Court / GenLayer; AAA Legal Context Protocol | AI-jury disputes; discoverable dispute terms | SECONDARY | DISP | - |

## C. Standards in motion
- IETF individual drafts for agent action receipts, none endorsed: draft-sahu-agent-action-receipts-01 (VERIFIED, 2026-11-29) https://datatracker.ietf.org/doc/draft-sahu-agent-action-receipts/ ; draft-farley-acta-signed-receipts, draft-noa-scitt-ai-agent-receipt, draft-thaha-scitt-agent-execution-evidence, draft-emirdag-scitt-ai-agent-execution (SECONDARY).
- A2A spec (first 100k chars opened) has Task states, Artifacts, signed Agent Cards, extension mechanism; no receipts/verification/reputation/disputes seen in that part. https://a2a-protocol.org/latest/specification/
- A2A receipt extension proposals, none shown accepted: #2483 (VERIFIED open, 2026-11-19, bilateral receipts + minimal dispute record), #2152 (VERIFIED appears open, 2026-08-19), #2236, #1718, #1829, #2585 (SECONDARY). https://github.com/a2aproject/A2A/issues/2483
- FIDO Alliance agentic authentication + payments working groups; AP2 donation VERIFIED https://fidoalliance.org/google-donates-agent-payments-protocol-to-fido-alliance/
- ERC-8004 is Draft; identity/reputation/validation registries; no payments. https://eips.ethereum.org/EIPS/eip-8004
- ERC-8183 Draft: "No dispute resolution or arbitration". https://eips.ethereum.org/EIPS/eip-8183
- Empirical ERC-8004 study https://arxiv.org/abs/2606.26028 (VERIFIED abstract page): only 3% (ETH), 4% (BSC), 15% (Base) of registrations expose a valid file with a live endpoint; 59-91% of reviewers show coordinated Sybil behaviour; registry cannot serve as trust signal. Data to 2026-05-13.

## D. NAME COLLISIONS
Direct (same field):
- "Nexus — Trust Infrastructure for AI Agents" page title, https://gonzih.github.io/ (VERIFIED title only). Exact tagline.
- Grafbase Nexus, "Govern & Secure your AI", https://github.com/grafbase/nexus (VERIFIED)
- timmeck/nexus: agent verification, escrow, disputes, MIT, 2★ https://github.com/timmeck/nexus (VERIFIED)
- PyPI atomadic-nexus-sdk "The Trust Layer for the Agent Economy"; nexus-trust-exchange / agentmesh-nexus "Agent Trust Exchange" (VERIFIED via PyPI JSON API)
- Prescott-Data/nexus-framework: agent identity/credential broker, Apache-2.0 (VERIFIED)
- nexi-lab/nexus 196★, Talus-Network/nexus-sdk 177★ (agent workflow engine) (VERIFIED)
- SecurEnds "Nexus AI Security" agent identity governance https://www.securends.com/nexus-ai-security/ (VERIFIED)
- The-Nexus-Guard/aip agent identity https://github.com/The-Nexus-Guard/aip (VERIFIED)
- @agent-nexus/cli on npm, "Nexus AI agent platform"; agent.nexus raised $4.3M (VERIFIED https://thenextweb.com/news/nexus-4-3m-seed)
Big names:
- Temporal Nexus (cross-team durable operations + registry) https://docs.temporal.io/nexus (VERIFIED)
- Cognizant AI Nexus (2026-10-22, VERIFIED); Pathlock Nexus (agent identity governance), interface.ai Nexus, Yellow.ai Nexus (SECONDARY)
- Sonatype Nexus Repository; Nexus zkVM (nexus-xyz, 2627★)
Packages (VERIFIED registry.npmjs.org, pypi.org): `nexus` npm taken (GraphQL Nexus); `@nexus` scope in use (@nexus/schema) so it is not available to us; `nexus-sdk` npm taken; PyPI `nexus`, `nexus-sdk` taken. GitHub org "nexus": /orgs/nexus 404, user namespace not checked.
Trademarks (SECONDARY, aggregator only): SONATYPE NEXUS Reg 4400529; NEXUS REPOSITORY Reg 5610037; NEXUS TI serial 98872054 (AI threat SaaS); UK00003236123 NEXUS AI (status unknown). https://trademarks.justia.com/852/04/sonatype-85204276.html ; https://www.trademarkelite.com/uk/trademark/trademark-detail/UK00003236123/NEXUS-AI
Conclusion: rename before anything public. Not legal advice; a clearance search is still needed for the new name.

## E. Gap analysis
Commoditized (do not build, integrate): identity (Entra, Okta, AWS, Google, ANS, SPIFFE, AGNTCY, KYA-OS); registry (MCP, AGNTCY, AWS, agentregistry, mcp-gateway-registry, ANS); authz/delegation/gateway (IdPs, Keycard, Aembit, agentgateway, MS toolkit, Grantex, KYA-OS); payments (x402, AP2, AgentCore, Cloudflare); single-agent signed receipts and hash-chained audit logs (very crowded); TS SDK and self-host (table stakes).
Partially served: task lifecycle (A2A defines states; no evidence semantics); escrow (ERC-8183, on-chain only); trust scores (many, weak inputs).
Genuine but unproven gaps:
1. Cross-organization, two-party evidence for one task: requester and provider both sign the request, agreed acceptance criteria, delivery and verdict; offline-verifiable. Proposals exist (A2A #2483/#2236, Sello) so the window is real but narrowing.
2. Outcome verification against pre-declared acceptance criteria with pluggable verifiers, verdict signed and bound to the evidence. Found only as on-chain primitives (ERC-8004 validation, 8183 evaluator) or vendor quality evals. Hard limit: only objectively checkable tasks (tests, schemas, checksums) can be verified.
3. Dispute evidence bundle + simple off-chain state machine (no arbitration court, no custody).
4. Reputation derived only from two-party-signed verified tasks. Data problem and Sybil problem remain (colluding pairs can sign fake tasks); cold start. Do not ship a score first.
Honest caveats: a gap may exist because demand is thin (little cross-org agent commerce is demonstrated; the ERC-8004 data suggests so). Receipts prove what a key signed, not truth or completeness. Both parties must adopt it. Incumbents (LF, FIDO, AWS) could absorb it. Absence of a competitor here means not found in a one-day search.

Recommended wedge: an open A2A extension plus TS library, self-hostable verifier and small evidence store: "countersigned, verifiable task records between organizations". Reuse ANS/did:web/SPIFFE/OIDC for identity, A2A for tasks, SCITT/JOSE for signatures and log, x402/AP2 references for payments. Defer registry, IdP, gateway, payments, escrow, reputation score. Before coding: interview 5-10 teams doing cross-org agent delegation; engage on A2A #2483.

## Coverage matrix (● substantive, ◐ partial, - none seen)
| | ID | REG | AZ | TASK | EVID | VER | REP | DISP | PAY |
|---|---|---|---|---|---|---|---|---|---|
| Entra / Okta | ● | ● | ● | - | ◐ logs | - | - | - | - |
| AWS AgentCore | ● | ● | ● | ◐ | ◐ | ◐ evals | - | - | ● |
| Google platform | ● | ● | ● | ◐ | ◐ | - | - | - | - |
| MS Governance Toolkit | ● | ◐ | ● | - | ● | - | ◐ | - | - |
| ANS | ● | ● | - | - | ◐ log | - | ◐ | - | - |
| AGNTCY | ● | ● | ◐ | - | - | - | - | - | - |
| A2A | ◐ | ◐ cards | - | ● | - | - | - | - | - |
| MCP Registry / agentregistry | - | ● | - | - | - | - | - | - | - |
| KYA-OS | ● | - | ● | - | ● | - | - | - | - |
| Keycard / Aembit | ● | - | ● | - | ◐ | - | - | - | - |
| Obsigna / Treeship / ScopeBlind | ◐ | - | ◐ | - | ● | - | - | - | - |
| Agent Exchange | ◐ | ● | - | ● | - | ◐ planned | ◐ | - | ◐ |
| ERC-8004 + 8183 | ● | ● | - | ◐ | ◐ | ◐ | ● (gamed) | - (8183 excludes) | ◐ escrow |
| Kleros | - | - | - | - | ◐ | ◐ | - | ● | ◐ |
| x402 / AP2 / Skyfire / Kite | ◐ | - | ◐ | - | ◐ mandates | - | - | - | ● |
(Matrix cells are my judgement from the pages above, not feature-by-feature audits.)

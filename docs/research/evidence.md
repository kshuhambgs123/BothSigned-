# NEXUS Phase 0 research: payments, evidence, security, legal (as of 2026-12-31)

Tags: VERIFIED = primary source opened (via a fetch tool, which summarises pages; re-read exact wording before quoting);
SECONDARY = third-party page or search summary; UNVERIFIED = not confirmed.
Recommendation: ADOPT / LATER (integrate later) / WATCH / REJECT.

## 1. Agentic payments

### x402
- VERIFIED Apache-2.0; TS (`@x402/*`: core, evm, svm, fetch, axios, express, hono, next, fastify, mcp, extensions, paywall), Python, Go. https://github.com/x402-foundation/x402
- VERIFIED `@x402/core`, `@x402/fetch`, `@x402/express` latest = 2.35.0. https://registry.npmjs.org/@x402/core/latest
- VERIFIED Protocol version 2 (spec history: v2.0, 2025-12-09): CAIP-2 network ids, facilitator POST /verify, POST /settle, GET /supported; flows authorization/upfront/escrow; EVM `exact` = EIP-3009 + EIP-712, 32-byte nonce, validity window. https://raw.githubusercontent.com/x402-foundation/x402/main/specs/x402-specification-v2.md
- VERIFIED x402 Foundation operational under Linux Foundation 2026-07-14; 40 members; premier incl. Adyen, AWS, Amex, Circle, Cloudflare, Coinbase, Google, Mastercard, Shopify, Stripe, Visa. https://www.linuxfoundation.org/press/linux-foundation-announces-operational-launch-of-x402-foundation-to-standardize-internet-native-payments-for-AI-agents-and-applications
- VERIFIED Signed offer + receipt extension: JWS (JCS payload, kid DID URL) or EIP-712; signature alone does not prove key authorisation (did:web, DNS TXT, registry, payTo key); wire shape may change. https://raw.githubusercontent.com/x402-foundation/x402/main/specs/extensions/extension-offer-and-receipt.md
- VERIFIED Testnets incl. Base Sepolia eip155:84532, Solana devnet; x402.org facilitator recommended for testing, no setup. https://docs.x402.org/core-concepts/network-and-token-support
- UNVERIFIED TSC composition/voting; faucet terms.
- REC: LATER (second payment adapter, testnet only). Store x402 signed receipts as evidence payloads.

### AP2
- VERIFIED v0.2.0, 2026-04-28. https://raw.githubusercontent.com/google-agentic-commerce/AP2/main/CHANGELOG.md
- VERIFIED Spec v0.2: Checkout and Payment Mandates, open (constraints, human-not-present) vs closed; SD-JWT; `vct` like `mandate.payment.1`; signed Checkout/Payment Receipts; defines dispute-evidence verification steps. https://ap2-protocol.org/ap2/specification/
- VERIFIED Apache-2.0; only SDK identified on repo page is Python (no TS SDK seen). https://github.com/google-agentic-commerce/AP2
- VERIFIED Donated to FIDO Alliance (announcement 2026-04-29 per FIDO page; Google blog/search says 04-28). https://fidoalliance.org/google-donates-agent-payments-protocol-to-fido-alliance/
- SECONDARY FIDO Payments Technical WG chaired by Mastercard and Visa members.
- REC: LATER. Design evidence model so AP2 mandates/receipts can be attached and referenced by hash. Do not invent a mandate format.

### ACP (OpenAI + Stripe)
- VERIFIED Latest stable 2026-04-17; status beta; Apache-2.0; OpenAI and Stripe are Founding Maintainers; neutral foundation is a stated long-term goal. https://github.com/agentic-commerce-protocol/agentic-commerce-protocol
- REC: WATCH (commerce checkout, outside trust core).

### UCP
- VERIFIED Apache-2.0; co-developed incl. Google, Shopify, Stripe; no formal governance described on pages read. https://ucp.dev/ , https://github.com/Universal-Commerce-Protocol/ucp
- SECONDARY date-based versions (e.g. 2026-01-11, shown on https://www.shopify.com/ucp snippet). Current version UNVERIFIED.
- REC: WATCH.

### Card networks
- VERIFIED Visa Trusted Agent Protocol uses RFC 9421 HTTP Message Signatures + agent registry. https://github.com/visa/trusted-agent-protocol (licence terms UNVERIFIED; SECONDARY: subject to Visa product terms https://developer.visa.com/docs/trusted-agent-protocol/product-terms)
- VERIFIED Mastercard Verifiable Intent: draft v0.1, Apache-2.0, layered SD-JWT, Python ref impl, Mastercard-maintained. https://github.com/agent-intent/verifiable-intent . SECONDARY: being contributed to FIDO.
- REC: WATCH. Adopt RFC 9421 (below) rather than a custom request signature.

### Stripe
- VERIFIED Stripe-Signature: `t`, one or more `v1` = HMAC-SHA256(secret, t + "." + raw body); ignore `v0` and debug entries; constant-time compare; default tolerance 5 min; never tolerance 0; multiple v1 during secret roll (up to 7 days); duplicates and out-of-order delivery possible -> dedupe by event id. https://docs.stripe.com/webhooks , https://docs.stripe.com/events/manage-webhook-endpoints
- VERIFIED Stripe now recommends general Sandboxes over legacy test mode for new integrations; CI should use separate sandbox. https://docs.stripe.com/sandboxes
- VERIFIED npm `stripe` 23.4.0, MIT. https://registry.npmjs.org/stripe/latest
- REC: ADOPT as first payment adapter (sandbox only), official SDK `constructEvent`/notification handler, raw-body route in NestJS. Note HMAC is symmetric: a Stripe webhook is not third-party-verifiable evidence; record it as an observation signed by NEXUS.

## 2. Evidence standards

### SCITT / COSE
- VERIFIED RFC 9943 SCITT Architecture (Proposed Standard, June 2026) https://www.rfc-editor.org/info/rfc9943
- VERIFIED RFC 9942 COSE Receipts (June 2026) https://www.rfc-editor.org/info/rfc9942
- VERIFIED RFC 10103 SCITT Reference APIs (Dec 2026) https://www.rfc-editor.org/info/rfc10103
- VERIFIED WG drafts: CCF receipts profile -08 in last call to 2027-01-07; MMR profile -01. https://datatracker.ietf.org/wg/scitt/documents/
- VERIFIED RFC 9052 COSE, STD 96, Aug 2022 https://www.rfc-editor.org/info/rfc9052
- UNVERIFIED maturity of a TypeScript SCITT/COSE-receipt library.
- REC: LATER. Keep records hashable/detached so they can be registered to a SCITT service (RFC 10103) in a later phase.

### IETF AUDIT (most relevant new item)
- VERIFIED BoF "Agent Use of Delegation and Interaction Traceability" approved (doc updated 2026-10-08), WG forming, not chartered. Scope: auditing observable agent behaviour across trust boundaries; record data models, context propagation, record store protocol, SCITT/RATS/vCon profiles. https://datatracker.ietf.org/doc/bofreq-kuhlewind-audit-agent-use-of-delegation-and-interaction-traceability/ , https://datatracker.ietf.org/group/audit/about/
- VERIFIED draft-kuehlewind-audit-architecture-01 (2026-09-07, individual): Interaction / Action / Delegation / Authorization Transition records; SCITT for transparency. https://datatracker.ietf.org/doc/draft-kuehlewind-audit-architecture/
- REC: WATCH closely; align vocabulary with it; participate. Do not claim conformance.

### Individual receipt drafts (none adopted)
- VERIFIED draft-sharif-agent-audit-trail-12 (2026-12-11): JSON, SHA-256 chain over RFC 8785, optional ECDSA/ML-DSA-65. https://datatracker.ietf.org/doc/draft-sharif-agent-audit-trail/
- VERIFIED draft-sahu-agent-action-receipts-01 (2026-11-29). https://datatracker.ietf.org/doc/draft-sahu-agent-action-receipts/
- VERIFIED draft-izmaylov-agent-permission-receipts-02 (2026-10-31). https://datatracker.ietf.org/doc/draft-izmaylov-agent-permission-receipts/
- SECONDARY draft-marques-asqav-compliance-receipts, draft-noa-scitt-ai-agent-receipt, draft-emirdag-scitt-ai-agent-execution, draft-thaha-scitt-agent-execution-evidence, draft-chueayen-attestation-receipts.
- Implication: "signed hash-chained agent receipts" is a crowded space; NOT a differentiator by itself.
- REC: REJECT adopting any one as the normative format; WATCH.

### RFC 8785 JCS
- VERIFIED June 2020, Informational (not Standards Track); I-JSON numbers (IEEE 754), large ints as strings, no NaN/Infinity. https://www.rfc-editor.org/info/rfc8785
- VERIFIED npm `canonicalize` 5.1.0 Apache-2.0; `json-canonicalize` 3.0.1 MIT.
- REC: ADOPT only for stable content hashes of JSON objects; do not rely on re-canonicalisation for signature verification (sign exact bytes via DSSE).

### DSSE / in-toto
- VERIFIED DSSE 1.0.2 (2024-05-10): PAE = "DSSEv1" SP len(type) SP type SP len(body) SP body; no canonicalisation; keyid unauthenticated. https://raw.githubusercontent.com/secure-systems-lab/dsse/master/protocol.md
- VERIFIED in-toto attestation framework v1.2 (Statement + Predicate + Envelope + Bundle), Apache-2.0, CNCF; bindings Go/Python/Rust/Java (no TS listed). https://github.com/in-toto/attestation , spec/README.md
- REC: ADOPT DSSE envelope + in-toto Statement v1 with a NEXUS predicate type. Small to implement in TS. This is the proposed evidence format. Algorithm: Ed25519 (design choice, not from a source).

### Sigstore / Rekor, transparency logs
- VERIFIED Rekor v2 GA 2025-10-10: tile-based; entry types only hashedrekord and dsse; no attestation storage; no signed timestamps (use a TSA); private deployment possible. https://blog.sigstore.dev/rekor-v2-ga/
- VERIFIED npm `@sigstore/verify` 4.1.5.
- VERIFIED C2SP tlog-tiles: static tiles, 256-wide, signed checkpoint, cosignatures. https://raw.githubusercontent.com/C2SP/C2SP/main/tlog-tiles.md
- VERIFIED Tessera: Go library, Apache-2.0, GCP/AWS(+MySQL,S3-compatible)/POSIX; Trillian v1 still in production use. https://github.com/transparency-dev/tessera . v1.0 announced https://blog.transparency.dev/tessera-v1-0-is-here (date not stated). Current release number UNVERIFIED.
- REC: MVP = per-tenant hash chain in PostgreSQL + periodic signed checkpoints (tlog-checkpoint format). State honestly: tamper-EVIDENT only against parties who hold an earlier checkpoint; the operator can rewrite otherwise. LATER: anchor checkpoints to Rekor v2 or a Tessera log / witnesses. REJECT blockchain anchoring and running Trillian v1 for new work. Privacy: never publish personal data or low-entropy unsalted hashes to a public log.

### RFC 3161
- VERIFIED Proposed Standard Aug 2001, updated by RFC 5816. https://www.rfc-editor.org/info/rfc3161
- REC: LATER, optional pluggable TSA over checkpoint hashes.

### W3C VC / SD-JWT / HTTP signatures
- VERIFIED VC Data Integrity 1.0 W3C Recommendation 2025-05-15; eddsa-jcs-2022 defined in companion EdDSA cryptosuite spec. https://www.w3.org/TR/vc-data-integrity/
- VERIFIED RFC 9901 SD-JWT, Proposed Standard Nov 2025. https://www.rfc-editor.org/info/rfc9901
- VERIFIED RFC 9421 HTTP Message Signatures, Feb 2024. https://www.rfc-editor.org/info/rfc9421
- VERIFIED npm `jose` 6.3.1 MIT.
- REC: VC Data Integrity LATER (export of reputation/identity attestations); SD-JWT LATER (needed for AP2/VI); RFC 9421 ADOPT for agent-to-agent request signing (coordinate with identity researcher).

## 3. Security guidance
- VERIFIED OWASP API Security Top 10 latest = 2023: API1 BOLA, API2 Broken Authentication, API3 BOPLA, API4 Unrestricted Resource Consumption, API5 BFLA, API6 Sensitive Business Flows, API7 SSRF, API8 Misconfiguration, API9 Inventory, API10 Unsafe Consumption. https://api-security.owasp.org/ . ADOPT as test checklist (API1, API7 critical: multi-tenancy, agent endpoint URLs/webhooks).
- VERIFIED (title/date) OWASP Top 10 for Agentic Applications 2026, 2025-12-09. https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/
- SECONDARY titles: ASI01 Agent Goal Hijack, ASI02 Tool Misuse and Exploitation, ASI03 Identity and Privilege Abuse, ASI04 Agentic Supply Chain, ASI05 Unexpected Code Execution, ASI06 Memory and Context Poisoning, ASI07 Insecure Inter-Agent Communication, ASI08 Cascading Failures, ASI09 Human-Agent Trust Exploitation, ASI10 Rogue Agents. https://www.picussecurity.com/resource/blog/owasp-top-10-for-agentic-applications-2026-what-every-security-team-should-know . ADOPT in threat model (ASI03, 07, 08, 10 most relevant).
- VERIFIED NIST NCCoE concept paper (DRAFT, Feb 2026; comments closed 2026-04-02): MCP, OAuth 2.0/2.1, OIDC, SPIFFE/SPIRE, SCIM, NGAC; asks for tamper-proof verifiable logs and non-repudiation; external untrusted agents explicitly out of initial scope. https://www.nccoe.nist.gov/sites/default/files/2026-02/accelerating-the-adoption-of-software-and-ai-agent-identity-and-authorization-concept-paper.pdf
- VERIFIED NIST blog 2026-10-27, ten proposed design tenets: distinct identification; linking/delegation/attenuation; least & zero standing privilege; short-lived revocable authz; human-in-the-loop triggers; mandates and constraints; separation of policy from reasoning; deterministic access decisions; continuous monitoring; immutable evidence (independent of the agent). https://www.nist.gov/blogs/cybersecurity-insights/design-tenets-agent-identity-management-systems . ADOPT as design requirements traceability matrix.
- SECONDARY NIST CAISI AI Agent Standards Initiative launched 2026-02-17. https://labs.cloudsecurityalliance.org/research/csa-research-note-nist-ai-agent-standards-initiative-2026040/
- VERIFIED MITRE ATLAS latest release tag v2026.12 (23 Dec; year inferred from tag). https://github.com/mitre-atlas/atlas-data/releases . Technique counts/IDs UNVERIFIED. ADOPT as threat-model reference, pin version.

## 4. Legal/privacy (not legal advice)

### GDPR
- VERIFIED Art. 17(1) erasure grounds, 17(3) exceptions incl. legal obligation and legal claims; Art. 22 solely automated decisions with legal/similarly significant effect. https://publications.europa.eu/resource/celex/32016R0679
- VERIFIED CJEU C-634/21 (SCHUFA): automated score that a third party draws strongly on for contract decisions is Art. 22 automated decision. https://publications.europa.eu/resource/celex/62021CJ0634
  -> reputation scores about natural persons (incl. sole-trader operators) need explainability, human review, contest path.
- VERIFIED EDPB Guidelines 02/2025 on blockchain, v2.0 adopted July 2026: technical impossibility is no excuse; salted/keyed hashes are still personal data but unlinkable after key/salt deletion; encrypted data is still personal data; perfectly hiding commitments; para 103-104 personal data should be off-chain; para 63 erasure by design. (Blockchain-specific; applying to our append-only log is analogy.) https://www.edpb.europa.eu/system/files/2026-07/edpb_guidelines_202502_blockchain_v2_en.pdf
- REC: ADOPT: log holds only salted/HMAC commitments + pseudonymous ids; payloads in separate deletable store (per-record salt, optional per-subject key); tombstones; configurable retention; legal hold.

### EU AI Act
- VERIFIED Art. 12 automatic logging over system lifetime (high-risk); Art. 19(1) providers and Art. 26(6) deployers keep logs >= 6 months unless other law provides. https://publications.europa.eu/resource/celex/32024R1689
- VERIFIED Regulation (EU) 2026/1744 (Digital Omnibus on AI): high-risk Chapter III Sections 1-3 apply 2027-12-02 (Art 6(2)/Annex III) and 2028-08-02 (Art 6(1)/Annex I); Art 50(2) grace to 2026-12-02 for systems already on market; no amendment to Art 12/19/26 found by text search. https://publications.europa.eu/resource/celex/32026R1744
- SECONDARY published OJ 2026-07-24, in force 2026-07-27 (text confirms 27 July 2026 for Arts 102-110 and third-day entry into force).
- REC: retention default >= 6 months configurable; never market NEXUS as making anyone "AI Act compliant". Most agent use cases are not automatically high-risk (judgement, UNVERIFIED).

## Not covered / open
CRA obligations for OSS, non-EU privacy law, payment-licensing (holding funds/escrow would raise regulatory issues: unresearched; keep NEXUS non-custodial), TS SCITT libraries, SPIFFE/OAuth (other researcher presumably).

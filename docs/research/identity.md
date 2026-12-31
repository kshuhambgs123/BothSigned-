# Phase 0 research: identity and authorization (as of 2026-12-31)

Tags: VERIFIED = primary source opened; SECONDARY = search summary / non-primary; UNVERIFIED = not confirmed.
Caveat: pages were read through a fetch tool that summarizes them with a small model, and long pages were only read in part (first ~100k chars). Re-read normative text before implementing.
"Analysis" lines are my judgment, not sourced facts.

## 1. SPIFFE / SPIRE  -> integrate later (design for it now)
- VERIFIED Open standards for workload identity; SVID formats X.509, JWT, and WIT-SVID. https://spiffe.io/docs/latest/spiffe-about/overview/
- VERIFIED CNCF Graduated 2022-08-23. https://www.cncf.io/projects/spiffe/
- VERIFIED SPIRE v1.17.0, published 2026-12-21. https://api.github.com/repos/spiffe/spire/releases/latest
- Analysis: do not require SPIRE for self-hosting. Accept a SPIFFE ID / JWT-SVID as one "workload binding" on an agent. Keep agent identifiers URI-shaped.

## 2. OAuth family
- RFC 8693 Token Exchange, Proposed Standard, Jan 2020. VERIFIED https://www.rfc-editor.org/info/rfc8693
  - Nested `act` claims: "Prior actors identified by any nested act claims are informational only." VERIFIED https://www.rfc-editor.org/rfc/rfc8693.html  -> ADOPT, but chain restriction must be enforced at each issuance.
- RFC 9449 DPoP, PS, Sep 2023. VERIFIED https://www.rfc-editor.org/info/rfc9449 -> adopt
- RFC 9396 RAR, PS, May 2023. VERIFIED https://www.rfc-editor.org/info/rfc9396 -> adopt (authorization_details as capability grammar)
- RFC 9635 GNAP, PS, Oct 2024. VERIFIED https://www.rfc-editor.org/info/rfc9635 -> reject for MVP (Analysis: ecosystem incl. MCP is on OAuth; GNAP library adoption UNVERIFIED)
- OAuth 2.1: draft-ietf-oauth-v2-1-18, 2026-12-11, expires 2027-06-14, WG document, not an RFC. VERIFIED https://datatracker.ietf.org/doc/draft-ietf-oauth-v2-1/ -> adopt its practices (PKCE etc.)
- RFC 10092 Identity and Authorization Chaining Across Domains, PS, Dec 2026 (token exchange then RFC 7523 JWT bearer). VERIFIED https://www.rfc-editor.org/info/rfc10092 -> integrate later (cross-org)
- OAuth Actor Profile for Delegation, draft-ietf-oauth-actor-profile-00, 2026-12-18 (McGuinness). Decisions use (sub, outermost act.sub); inner actors are never used for access control; issuer-scoped actor ids; sub_profile; cnf binds presenter. VERIFIED (partial read) https://datatracker.ietf.org/doc/draft-ietf-oauth-actor-profile/ -> adopt claim shape, mark experimental
- Transaction Tokens draft-11, 2026-07-30, WG consensus, not yet submitted to IESG. VERIFIED https://datatracker.ietf.org/doc/draft-ietf-oauth-transaction-tokens/ -> watch
- OAuth WG list: attestation-based client auth -12 (consensus), client ID metadata document -03, delegate SD-JWT -00, ID-JAG -06, SD-JWT VC -28 (RFC Ed queue), RFC 9901 SD-JWT, RFC 10100 Token Status List (Dec 2026), RFC 10070 JWT client auth updates. VERIFIED (list page) https://datatracker.ietf.org/wg/oauth/documents/
- MCP authorization (revision 2026-07-28): OAuth 2.1 (references draft -13), MUST RFC 9728 and RFC 8707, SHOULD Client ID Metadata Documents, DCR deprecated. Optional at protocol level. Example shows Bearer tokens. VERIFIED https://modelcontextprotocol.io/specification/latest/basic/authorization -> adopt for any MCP-facing surface

## 3. IETF agent identity / WIMSE / signatures
- WIMSE documents. VERIFIED https://datatracker.ietf.org/wg/wimse/documents/
  - arch-09 (2026-11-16), identifier-04 (WG consensus, awaiting write-up), mutual-tls-03, workload-creds-03, wpt-02, workload-authz-grant-02
  - http-signature-09 (AD evaluation), workload-identity-practices-09 (IESG telechat 2027-01-07)
  - ~30 individual drafts on agent delegation chains / evidence, none adopted, e.g. draft-asor-wimse-agent-delegation-chain-04, draft-munoz-wimse-authorization-evidence-02, draft-ezell-wimse-delegation-interop-profile-03 (2026-12-30), draft-nennemann-wimse-ect-01. (Titles only; bodies not read.)
- draft-ietf-wimse-aims-01 "AI Identity Management System", 2026-11-02, expires 2027-05-06, Informational intent, adopted WG doc. Authors incl. Kasselman, Lombardo, Rosomakho, Campbell, Steele, Parecki. Defines no new protocol; composes WIMSE, SPIFFE, OAuth (token exchange, txn tokens, identity chaining, sender constraint), SSF/CAEP, CIBA, AuthZEN. VERIFIED https://datatracker.ietf.org/doc/draft-ietf-wimse-aims/ -> ADOPT as reference architecture
- draft-klrc-aiagent-auth-03 expired, replaced by AIMS. VERIFIED https://datatracker.ietf.org/doc/draft-klrc-aiagent-auth/
- RFC 9421 HTTP Message Signatures, PS, Feb 2024. VERIFIED https://www.rfc-editor.org/info/rfc9421 -> adopt
- Web Bot Auth: draft-ietf-webbotauth-httpsig-protocol-01, 2026-10-29. Signature, Signature-Input, Signature-Agent; JWKS directory at /.well-known/http-message-signatures-directory; body not covered unless Content-Digest signed; covering only @authority permits replay until expiry; no authorization or delegation (sec 4.6). VERIFIED (nearly full) https://datatracker.ietf.org/doc/draft-ietf-webbotauth-httpsig-protocol/ and https://datatracker.ietf.org/wg/webbotauth/documents/ -> integrate later (make agent key directory format compatible)
- Node libs: http-message-signatures 1.1.6 (ISC) https://registry.npmjs.org/http-message-signatures/latest ; web-bot-auth 0.3.0 (Apache-2.0, Cloudflare) https://registry.npmjs.org/web-bot-auth/latest . VERIFIED metadata; code quality UNVERIFIED.

## 4. OpenID Foundation / OpenID4VC
- Agent Auth (AAuth) Working Group announced 2026-11-24, first meeting 2026-11-30. Scope: agent identity with PoP on every request and no pre-registration, person identity, authorization, governance, delegation, discovery, events. AAuth I-Ds are initial contributions, adoption to be decided. VERIFIED https://openid.net/announcing-the-agent-auth-aauth-working-group/
- AAuth timelines (implementer's draft Q2 2027, final Q1 2028) and IETF OAuth preferring to import ideas: SECONDARY (search summary).
- Individual draft draft-hardt-oauth-aauth-protocol-12 says no further I-D revisions; SECONDARY https://datatracker.ietf.org/doc/draft-hardt-oauth-aauth-protocol/12/
- AIIM Community Group: main output is Oct 2025 whitepaper "Identity Management for Agentic AI" (arXiv 2510.25819); SECONDARY. CG page shows nothing newer: VERIFIED https://openid.net/cg/artificial-intelligence-identity-management-community-group/
- AuthZEN Authorization API 1.0: Final, 2026-01-11. VERIFIED https://openid.net/specs/authorization-api-1_0.html -> ADOPT for PDP API shape
- OpenID4VP/VCI 1.0 final (2025), HAIP self-certification 2026: SECONDARY https://openid.net/openid4vp-and-openid4vci-conformance-tests-are-complete-and-open-for-self-certification/
- Verdict: AAuth watch; OpenID4VC integrate later (wallet/human credential flows, not agent-to-agent MVP).

## 5. W3C DIDs / VC
- VC Data Model 2.0: Recommendation 2025-05-15. VERIFIED https://www.w3.org/TR/vc-data-model-2.0/ -> integrate later (export attestations / reputation as VCs)
- DID Core 1.1: Candidate Recommendation Draft 2026-12-16 (not a Recommendation). VERIFIED https://www.w3.org/TR/did-1.1/ -> integrate later
- did:web / did:key method spec status: UNVERIFIED (not opened).

## 6. ERC-8004
- Status: DRAFT (Standards Track ERC), created 2025-08-13; authors De Rossi, Crapis, Ellis, Reppel. Identity (ERC-721), Reputation, Validation registries. Feedback is a signed integer, not a cryptographic signature requirement; incentives/slashing out of scope. VERIFIED https://eips.ethereum.org/EIPS/eip-8004
- Deployments: Identity + Reputation on 25 mainnets and 23 testnets listed; Identity 0x8004A169FB4a3325136EB29fA0ceB6D2e539a432, Reputation 0x8004BAa17C55a88189AE136b182e5fdA19dE9b63 (mainnets); contracts upgradeable; CC0; Validation Registry still being revised. VERIFIED (repo README; on-chain state not checked) https://github.com/erc-8004/erc-8004-contracts
- Verdict: integrate later as optional adapter; mirror its registration-file fields. Never a dependency.

## 7. Policy engines
| Engine | License | Latest | Node/TS | Notes |
| Cedar | Apache-2.0 | core v4.16.0 (2026-12-16) | @cedar-policy/cedar-wasm 4.16.0, has nodejs export | in-process, schema validation |
| OpenFGA | Apache-2.0 | v1.23.1 (2026-12-10) | @openfga/sdk 0.9.8 | separate server; Postgres 14+/MySQL/SQLite beta; CNCF Incubating 2025-10-28 |
| SpiceDB | Apache-2.0 | v1.58.0 (2026-12-14) | @authzed/authzed-node 1.6.1 | separate server; Postgres etc.; managed offering from AuthZed |
| OPA | Apache-2.0 | v1.23.3 (2026-12-16) | @open-policy-agent/opa-wasm (README says Work in Progress) | CNCF Graduated |
VERIFIED sources:
- https://github.com/cedar-policy/cedar/blob/main/README.md , https://api.github.com/repos/cedar-policy/cedar/releases/latest , https://registry.npmjs.org/@cedar-policy/cedar-wasm/latest , https://docs.cedarpolicy.com/
- https://github.com/openfga/openfga , https://api.github.com/repos/openfga/openfga/releases/latest , https://registry.npmjs.org/@openfga/sdk/latest , https://www.cncf.io/projects/openfga/ , https://openfga.dev/docs/modeling/agents (agents as principals; task-based grants with expiry, turn limits, agent binding)
- https://github.com/authzed/spicedb , https://api.github.com/repos/authzed/spicedb/releases/latest , https://registry.npmjs.org/@authzed/authzed-node/latest
- https://github.com/open-policy-agent/opa , https://api.github.com/repos/open-policy-agent/opa/releases/latest , https://github.com/open-policy-agent/npm-opa-wasm
Analysis (delegation fit): none of these alone issues attenuable credentials. Effective permission = intersection(principal grant, every hop's grant, resource policy). Store grants in Postgres, check subset at issuance, evaluate with Cedar at use. Cedar: adopt. OpenFGA: integrate later behind same interface if ReBAC needed. SpiceDB: reject for now (duplicates OpenFGA role). OPA: reject as core (operators can plug via AuthZEN).

## 8. Attenuable delegation
- Biscuit: chain of signed blocks, Ed25519 default (also P-256/P-384), per-block revocation ids, third-party blocks, spec v3.0-3.3. VERIFIED https://doc.biscuitsec.org/reference/specifications . @biscuit-auth/biscuit-wasm 0.7.0 Apache-2.0 https://registry.npmjs.org/@biscuit-auth/biscuit-wasm/latest ; README says Node needs --experimental-wasm-modules (may be stale; test) https://github.com/eclipse-biscuit/biscuit-wasm -> watch / spike for offline attenuation
- UCAN: spec page says 1.0.0 https://github.com/ucan-wg/spec ; ts-ucan README badge says 0.8.1 https://github.com/ucan-wg/ts-ucan ; npm ucans 0.10.0 https://registry.npmjs.org/ucans/latest . VERIFIED. TS 1.0 implementations: UNVERIFIED. -> reject for now
- Macaroons: several npm ports, maintenance unclear (SECONDARY, search only). Analysis: HMAC design requires the verifier to hold the root key, poor fit for cross-org verification -> reject.

## 9. JOSE, Ed25519, key custody
- jose 6.3.1, MIT. VERIFIED https://registry.npmjs.org/jose/latest , https://github.com/panva/jose -> adopt
- RFC 9864 (Oct 2025) deprecates polymorphic "EdDSA" JOSE/COSE identifiers for "Ed25519"/"Ed448". VERIFIED https://www.rfc-editor.org/info/rfc9864 . jose support for alg "Ed25519": UNVERIFIED (test it).
- node:crypto supports Ed25519 keygen/sign/verify (also ML-DSA listed). VERIFIED (v26 docs) https://nodejs.org/api/crypto.html
- Node: 26 Active LTS (since 2026-10-28), 24 and 22 Maintenance LTS; 22 EOL 2027-04-30, 24 EOL 2028-04-30. VERIFIED https://raw.githubusercontent.com/nodejs/Release/main/README.md . Analysis: target 26, CI 24+26 (NestJS on 26 UNVERIFIED).
- Vault: BSL 1.1 for 1.15.0+, licensor IBM; production use allowed except competing hosted/embedded offerings; change license MPL 2.0 after 4 years. VERIFIED https://github.com/hashicorp/vault/blob/main/LICENSE
- OpenBao: MPL-2.0, OpenSSF, v2.7.4 (2026-12-17); Transit supports ed25519. VERIFIED https://github.com/openbao/openbao , https://api.github.com/repos/openbao/openbao/releases/latest , https://openbao.org/docs/secrets/transit/
- AWS KMS: Ed25519 since 2025-11-07. VERIFIED https://aws.amazon.com/about-aws/whats-new/2025/11/aws-kms-edwards-curve-digital-signature-algorithm/ (4096-byte message limit: SECONDARY)
- GCP KMS: EC_SIGN_ED25519 listed under software protection only, not HSM. VERIFIED https://docs.cloud.google.com/kms/docs/algorithms
- Azure Key Vault (vaults): EC curves P-256, P-384, P-521, P-256K; no Ed25519. VERIFIED https://learn.microsoft.com/en-us/azure/key-vault/keys/about-keys (Managed HSM page not opened)
- Analysis: Signer interface + algorithm agility (Ed25519 default, ES256 second). Agents hold their own private keys; server stores public keys only.

## 10. Redis / Valkey / BullMQ
- Redis <=7.2 BSD-3; 7.4-7.8 RSALv2 or SSPLv1; >=8.0 RSALv2 or SSPLv1 or AGPLv3. ioredis and node-redis MIT. VERIFIED https://redis.io/legal/licenses/
- Valkey BSD-3-Clause, 9.2.2 (2026-12-09). VERIFIED https://github.com/valkey-io/valkey , https://api.github.com/repos/valkey-io/valkey/releases/latest
- BullMQ 6.9.13, MIT; ioredis/redis/pg are optional peer deps. VERIFIED https://registry.npmjs.org/bullmq/latest . BullMQ Pro is a separate product with extra features (groups, batches) https://github.com/taskforcesh/bullmq
- Docs: Redis >=6.2, Valkey and Dragonfly compatible, and a PostgreSQL >=13 backend. VERIFIED https://docs.bullmq.io/
- CI tests Valkey 8 (not 9) in job node-valkey. VERIFIED https://raw.githubusercontent.com/taskforcesh/bullmq/master/.github/workflows/test.yml
- ioredis latest 6.2.0 needs Node >=20. VERIFIED https://registry.npmjs.org/ioredis/latest
- Analysis: ship Valkey as default; test Valkey 9 ourselves. BullMQ PostgreSQL backend could remove Redis from the minimal install (maturity UNVERIFIED; spike).

## Cross-cutting analysis
- Standards already cover identity and token mechanics; AIMS composes them. NEXUS should not invent an identity or auth protocol.
- Gap (based on RFC 8693 / actor profile treating prior actors as informational, and WIMSE delegation drafts being unadopted individual drafts): verifiable, attenuating multi-hop delegation plus signed evidence tying each action to its grant chain. Gap claim is my inference; vendors/products were not surveyed.
- Churn risk: AIMS, actor profile, Web Bot Auth, AAuth, WIMSE creds are all drafts. Put each behind a versioned adapter.

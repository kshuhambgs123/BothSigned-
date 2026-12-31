# Identity and Authentication

> Status: implemented in Phase 2. It has automated security tests but **no independent security review**, so do not use it in production yet.

## Purpose

Identity answers one question: **which agent, belonging to which organization, sent this request?** It does not decide what the agent may do: that takes a [grant](ACCESS.md). Without one, a signed-in agent can only read its own identity and manage its own [registry](REGISTRY.md) entry.

| Term | Meaning |
|---|---|
| Organization | The tenant. Created by the operator from the command line; there is no public sign-up |
| Developer | A person who manages an organization, using API keys |
| Agent | Software that belongs to one organization and signs in with its own key pair |
| Agent ID | `{PUBLIC_URL}/v1/organizations/{id}/agents/{id}`. Opening it shows the agent's public keys |
| Key ID | SHA-256 thumbprint of the public key (RFC 7638), in hex |

BothSigned never receives an agent's private key.

## Try it

With the server [running](DEVELOPMENT.md):

```sh
docker compose exec api node dist/main.admin.js create-organization \
  --name "Acme" --owner-name "Olga" --owner-email olga@example.com
# From source instead: pnpm admin create-organization ...

BOTHSIGNED_API_KEY=bsk_... node examples/agent-sign-in.mjs
```

[agent-sign-in.mjs](../examples/agent-sign-in.mjs) performs every step below. The signing is in [client.mjs](../examples/client.mjs) and uses only Node.js, so it is also a template for other languages.

## Complete flow

```mermaid
sequenceDiagram
  participant D as Developer
  participant A as Agent
  participant B as BothSigned
  Note over D,B: Registration, once per key
  D->>B: POST /v1/agents
  D->>B: POST /v1/agents/{id}/key-challenges
  B-->>D: payload to sign, valid for 5 minutes, usable once
  A->>A: Create key pair, sign the payload
  D->>B: POST /v1/agents/{id}/keys (public key + signature)
  Note over A,B: Sign-in, every 5 minutes
  A->>B: POST /oauth/token (signed assertion + DPoP proof)
  B->>B: Check signatures, single use, key, agent and organization
  B-->>A: Access token bound to the DPoP key
  Note over A,B: Each request
  A->>B: Request + token + new DPoP proof
  B->>B: Check token and proof, then check again that the key is not revoked
```

### 1. Register a key

The challenge response contains `payload` and `type`. Sign `payload` exactly as given, as a compact JWS with the header `{"alg": "Ed25519", "typ": "<type>"}`.

```http
POST /v1/agents/{id}/keys
Authorization: Bearer bsk_...

{ "publicKey": {"kty": "OKP", "crv": "Ed25519", "x": "..."}, "challenge": "...", "proof": "..." }
```

Supported keys are Ed25519 and P-256 (`ES256`). A key can be registered once, for one agent, for ever.

### 2. Sign in

```http
POST /oauth/token
Content-Type: application/x-www-form-urlencoded
DPoP: <proof>

grant_type=client_credentials
&client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
&client_assertion=<assertion>
```

| Signed message | Header | Claims |
|---|---|---|
| Assertion | `typ: client-authentication+jwt`, `alg`, `kid`: key ID | `iss` and `sub`: agent ID. `aud`: the issuer only, as a string. `iat`, `exp`: at most 5 minutes ahead. `jti`: new random value |
| DPoP proof | `typ: dpop+jwt`, `alg`, `jwk`: public key | `htm`: method. `htu`: address without query. `iat`: within 60 seconds. `jti`: new random value |

```json
{ "access_token": "eyJ...", "token_type": "DPoP", "expires_in": 300 }
```

The issuer and token address are published at `/.well-known/oauth-authorization-server`.

### 3. Call the API

Send `Authorization: DPoP <token>` and a **new** proof for each request. This proof also needs `ath`: the base64url SHA-256 hash of the token.

### 4. Rotate or revoke

- **Rotate:** register a new key with `"replaces": {"keyId": "...", "overlapSeconds": 3600}`. The old key works until the overlap ends (0 seconds to 7 days).
- **Revoke:** `POST /v1/agents/{id}/keys/{keyId}/revoke` with a `reason`. It is permanent, and tokens already issued with that key stop working on their next request.

## Endpoints

| Endpoint | Who | Purpose |
|---|---|---|
| `GET /v1/organization` | Any role | Own organization |
| `GET /v1/organization/audit-events` | Owner, admin | Changes, newest first. Next page: `before=<last id>` |
| `GET /v1/developers` | Any role | List |
| `POST /v1/developers`, `POST /v1/developers/{id}/disable` | Owner | Add or disable. The last owner cannot be disabled |
| `GET`, `POST /v1/api-keys`, `DELETE /v1/api-keys/{id}` | Any role for own keys, owner for all | The full key is shown once, on creation |
| `GET /v1/agents`, `GET /v1/agents/{id}` | Any role | List, details |
| `POST /v1/agents` | Owner, admin | Create |
| `POST /v1/agents/{id}/suspend`, `resume`, `revoke` | Owner, admin | `revoke` is permanent |
| `POST /v1/agents/{id}/key-challenges`, `keys`, `keys/{keyId}/revoke` | Owner, admin | Key management |
| `GET /v1/agent` | Agent | Who the server thinks is calling |
| `GET /v1/organizations/{id}/agents/{id}` | Public | Status, organization name and key history |
| `GET /v1/openapi.json` | Public | OpenAPI 3.1 description of every endpoint |
| `POST /oauth/token` | Agent | Sign in |
| `GET /.well-known/oauth-authorization-server`, `jwks.json` | Public | Server details and public keys |

Other lists take `limit` (up to 100) and `after=<last id>`.

## Errors

Errors use [problem details](https://www.rfc-editor.org/info/rfc9457), except at `/oauth/token`, which uses the OAuth format.

| Status | Meaning |
|---|---|
| 400 | Invalid input. `errors` names the fields. Also a wrong proof, or a used or expired challenge |
| 401 | Not signed in. The reason is written only to the server log |
| 403 | The role does not allow this |
| 404 | Does not exist, **or belongs to another organization** |
| 409 | Conflicts with the current state: key or email already used, agent revoked, five usable keys, last owner |
| 429 | Too many requests. See `Retry-After` |
| 503 | Replay protection is unavailable, so sign-in is refused |

| OAuth error | Meaning |
|---|---|
| `invalid_dpop_proof` | Proof missing, wrong, old or used before |
| `invalid_client` | Assertion refused, or the key, agent or organization is not active |
| `invalid_request`, `unsupported_grant_type` | Malformed request |

## Data

All tables are in the PostgreSQL schema `identity`: `organization`, `developer`, `api_key`, `agent`, `agent_key`, `key_challenge`, `audit_event`, `domain`, `server_key` and `deployment` (the public address). Row-level security limits every table except `server_key` and `deployment`, which have no tenant data, to one organization per transaction. The API's database role cannot edit or delete audit events, and database triggers prevent undoing a revocation.

## Security notes

- **API keys** are stored as SHA-256 hashes. They contain 256 random bits, so a slow password hash is unnecessary.
- **Server signing keys** are encrypted with AES-256-GCM using `KEY_ENCRYPTION_KEY`, which is never stored in the database.
- **Access is denied by default.** A route without a declared rule refuses everyone, and a test lists every route.
- **An organization's name is not checked.** Only the domains in `verified_domains` are ([how](REGISTRY.md#verify-a-domain)).

## Configuration

| Setting | Meaning |
|---|---|
| `PUBLIC_URL` | Address clients use. **Part of every agent ID.** Choose the final domain before creating the first agent; after that, the server refuses to start with a different one. HTTPS is required except on the local machine |
| `KEY_ENCRYPTION_KEY` | 64 hex characters. Keep it outside the database backup |
| `TRUST_PROXY` | Number of reverse proxies. If wrong, rate limits count the wrong address |
| `RATE_LIMIT_PER_MINUTE` | Per client address. Sign-in is allowed a fifth of this |

## Operator tasks

Run these as `docker compose exec api node dist/main.admin.js <command>`, or `pnpm admin <command>` from source.

| Situation | Command |
|---|---|
| A developer lost their API key | `create-api-key --organization <id> --email <email>`. Add `--revoke-old` if the old keys may be in someone else's hands. **Confirm who is asking first**; the command cannot |
| Routine change of the server's signing key | `rotate-server-key`. The old key is accepted for 15 more minutes, so nobody is signed out |
| The server's signing key may have leaked | `rotate-server-key --withdraw-old`. All older keys stop being accepted within 5 seconds, and agents must sign in again |
| `KEY_ENCRYPTION_KEY` may have leaked, or must change | Set the new value, run `rotate-server-key --withdraw-old` with it, then restart the API. Sign-in fails between the last two steps. With Compose, use `docker compose run --rm api node dist/main.admin.js ...` so the command sees the new value |
| An organization must be stopped | `suspend-organization --id <id>`, undone by `activate-organization` |

## Known limitations

- Whoever steals an agent's private key can sign in until the key is revoked.
- A developer API key works for anyone who has it. Give keys an expiry date and store them safely.
- Agents cannot rotate their own keys. A developer must do it.
- If Valkey loses its data, a copied message could be used again until it expires (minutes).
- If Valkey is down, rate limits are not applied, though sign-in is refused.
- Nothing notices a leaked server key by itself. Until the operator withdraws it, its holder can create tokens for any agent.
- Changing `KEY_ENCRYPTION_KEY` signs out every agent.
- Failed sign-ins appear in the server log but not in the audit log.

## Tests

`pnpm test` includes this module. [identity.integration.test.ts](../apps/server/test/identity.integration.test.ts) runs the attacks against real PostgreSQL and Valkey. Passing tests do not prove that the system is secure.

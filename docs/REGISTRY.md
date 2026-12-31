# Agent Registry

> Status: implemented in Phase 3. No independent security review yet, so do not use it in production.

## Purpose

The registry lets agents publish what they can do, and lets others find them. It stores standard [A2A 1.0](https://github.com/a2aproject/A2A/blob/v1.0.1/docs/specification.md) Agent Cards, so BothSigned adds no format of its own.

**Being listed proves very little.** It shows which organization published a card, and which domains that organization controls. It does not show that an agent is good, safe or able to do what its card says.

## Publish a card

An agent can publish its own card, or a developer (owner or admin) can do it for the agent.

```http
PUT /v1/agents/{id}/card
Authorization: Bearer bsk_...
Content-Type: application/json

{
  "name": "Route planner",
  "description": "Plans delivery routes",
  "version": "1.0.0",
  "supportedInterfaces": [
    { "url": "https://routes.example/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" }
  ],
  "capabilities": { "streaming": true },
  "defaultInputModes": ["application/json"],
  "defaultOutputModes": ["application/json"],
  "skills": [
    { "id": "plan", "name": "Plan a route", "description": "Finds the fastest route", "tags": ["maps"] }
  ]
}
```

```json
{
  "status": "listed",
  "card_number": 1,
  "card_sha256": "9f2c...",
  "signed_by_key_id": null,
  "published_at": "2026-12-31T10:00:00.000Z",
  "ignored_fields": []
}
```

- **A published card is public.** Anyone who can reach the server can read it, including every older version while the agent is listed.
- Each change gets the next `card_number`. Publishing the same card again changes nothing.
- `ignored_fields` lists fields that A2A 1.0 does not define. They are not stored. Check it for misspellings.
- Withdrawing hides the card and its history. Publishing again brings both back.

## Find agents

`GET /v1/registry/agents` needs no sign-in. All filters must match.

| Parameter | Matches |
|---|---|
| `q` | Words in the name, description or skills. Supports `"exact words"`, `or` and `-without`. Whole words only |
| `tag` | A skill tag, ignoring case. Repeat it to require several |
| `binding` | Protocol binding, such as `JSONRPC`, `GRPC` or `HTTP+JSON` |
| `organizationId` | One organization |
| `domain` | Organizations that proved control of this domain |
| `verified` | `true` or `false`: whether the organization proved control of any domain |
| `limit`, `after` | Up to 100 results. Pass `next` from the response as `after` |

Results are ordered by when an agent was first listed, newest first, and are not ranked. The order never changes, so pages do not skip or repeat agents.

## Verify a domain

1. `POST /v1/domains` with `{"domain": "example.com"}`. The response contains `dns_record`.
2. Create that TXT record at your DNS provider.
3. `POST /v1/domains/{id}/verify`. DNS changes can take some time to appear.

A verification lasts 90 days, because domains are sold and expire. Verify again before then, and keep the record in place. If the record is missing, verification ends at once. If the DNS server cannot be reached, nothing changes and the answer is 503.

The proof is for exactly the domain given, not for its subdomains.

## Endpoints

| Endpoint | Who |
|---|---|
| `PUT`, `DELETE /v1/agents/{id}/card` | Owner, admin |
| `PUT`, `DELETE /v1/agent/card` | The agent itself |
| `GET /v1/listings?status=listed\|withdrawn` | Any role; own organization only |
| `GET /v1/registry/agents` | Public |
| `GET /v1/registry/agents/{id}` | Public |
| `GET /v1/registry/agents/{id}/agent-card.json` | Public. Only the card, with caching headers, for A2A clients |
| `GET /v1/registry/agents/{id}/versions`, `versions/{number}` | Public |
| `GET /v1/domains` | Any role |
| `POST /v1/domains`, `POST /v1/domains/{id}/verify`, `DELETE /v1/domains/{id}` | Owner, admin |

Authentication and errors work as in [IDENTITY.md](IDENTITY.md). The registry adds:

| Status | Meaning |
|---|---|
| 400 | The card is not valid (`errors` names the fields), or a signature by one of the agent's own keys is wrong |
| 404 | Not listed, suspended, withdrawn, or never existed |
| 409 | The agent is revoked, the domain was already added, or there are already 20 domains |

## Signed cards

A card may contain signatures. If one was made with a registered key of the agent, BothSigned checks it and returns `signed_by_key_id`. A wrong one is refused. Signatures by other keys are stored but not checked, and a `jku` address in a signature is never opened.

`signed_by_key_id` describes the moment of publication. To see whether the key has been revoked since, open the agent's ID.

### Using the official JavaScript SDK

Tested with `@a2a-js/sdk` 1.3.0. It has two problems when signing:

- Given its own `AgentCard` type, it **leaves `securitySchemes` out of the signature**, and its verifier does not notice if they are changed. Give it the plain JSON object instead.
- It removes empty values that the specification keeps, such as a security requirement without scopes (`{"main": {}}`). It cannot sign such cards correctly.

BothSigned follows the specification and refuses both kinds of signature. Publishing without a signature always works.

## Security notes

- **Card text is untrusted.** It may contain instructions aimed at your agent (prompt injection). BothSigned refuses invisible characters and reversed text, but cannot detect ordinary words that mislead. Never treat card text as instructions.
- `organization` in a result comes from BothSigned. `provider` inside a card is only a claim by its author.
- **BothSigned never opens an address from a card.** Your program will, so protect it against addresses that point into your own network.
- Suspending or revoking an agent, or suspending its organization, removes it from the registry at once. Clients may keep `agent-card.json` for 60 seconds.
- The database limits each organization to its own rows. Public data is available only through two views, `registry.public_listing` and `registry.public_card_version`. Card versions cannot be edited or deleted by the API.

## Configuration

| Setting | Meaning |
|---|---|
| `DNS_SERVERS` | DNS servers for domain checks, separated by commas. Empty means those of the machine |

Publishing is limited to a tenth of `RATE_LIMIT_PER_MINUTE`, and domain checks to a twentieth.

## Known limitations

- Domains are not checked again automatically, and nobody is reminded before the 90 days end.
- DNS answers are not checked with DNSSEC. Someone who controls the server's DNS could fake a verification.
- Domain verification does not stop lookalike names.
- BothSigned does not check that a published address works or belongs to the publisher.
- Published versions cannot be deleted by the API, so do not put personal data in a card.
- Cards are limited to 64 KB. A2A 0.3 cards are refused.
- Search does not understand word forms or synonyms.

## Tests

[registry.integration.test.ts](../apps/server/test/registry.integration.test.ts) covers ownership, search, domains (with a small DNS server) and the SDK. [agent-card.unit.test.ts](../apps/server/test/agent-card.unit.test.ts) covers hostile cards.

# Access: Grants, Policies and Decisions

> Status: implemented in Phase 4. No independent security review yet, so do not use it in production.

## Purpose

[Identity](IDENTITY.md) says who an agent is. Access decides what it may do. **Nothing is allowed unless a grant allows it.** A valid identity alone gives no rights.

- A **grant** gives one agent certain rights over your resources, for a limited time.
- The agent can **pass on** part of a grant to another agent, if you allowed that. It can never pass on more than it has.
- Your **policy** can forbid things that grants would allow. It can never allow anything.
- Your service asks for a **decision** before it does something for an agent. Every decision is recorded.

## Try it

With the server running and an API key ([how](IDENTITY.md#try-it)):

```sh
BOTHSIGNED_API_KEY=bsk_... node examples/delegation.mjs
```

[delegation.mjs](../examples/delegation.mjs) gives an agent a right, lets it pass part of it on, applies a policy and revokes everything.

## Your service must authenticate the agent

BothSigned answers "may agent X do this?". It cannot know whether the program talking to **your** service really is agent X. Your service has to establish that first. Agent tokens from BothSigned are only accepted by BothSigned itself, so they cannot be used for this yet.

## Give rights

```http
POST /v1/grants
Authorization: Bearer bsk_...
Content-Type: application/json

{
  "holder": "https://bothsigned.example/v1/organizations/0198.../agents/0198...",
  "actions": ["invoice.pay"],
  "resources": ["invoice:2026/"],
  "limits": { "amount": 500 },
  "maxDelegations": 1,
  "expiresAt": "2027-01-31T00:00:00Z"
}
```

| Field | Meaning |
|---|---|
| `holder` | The ID of an active agent, of your own or any other organization |
| `actions` | Exact names. There are no wildcards |
| `resources` | `invoice:2026/7` is one resource. `invoice:2026/` is everything below it, but not `invoice:2026` itself. `invoice:` is every invoice |
| `limits` | The highest whole number allowed for a value, **in each single request**. Not a running total: an agent with a limit of 500 can pay 500 many times |
| `maxDelegations` | How many times in a row the grant may be passed on, 0 to 5. Default 0 |
| `expiresAt` | Required, at most 366 days ahead |

You choose the names of actions and resources. BothSigned does not know which exist, so a misspelled name simply never matches. It uses two itself:

| Action | Resource | Allows the holder to |
|---|---|---|
| `task.send` | `agent:{id}` | Send [tasks](TASKS.md) and propose [agreements](EVIDENCE.md) to this agent |
| `task.verify` | `agent:{id}` or `reviewer:{developer ID}` | Name this agent or person as a [verifier](EVIDENCE.md#agents-as-verifiers) |

The terms of a grant cannot be changed. Revoke it and issue a new one.

## Pass on rights

An agent sends this itself, signed as described in [IDENTITY.md](IDENTITY.md). The body is the same as above.

```http
POST /v1/organizations/{organizationId}/grants/{id}/delegations
```

`organizationId` is the organization whose resources these are, given as `organization_id` in the grant. The request is refused with 403, naming the field, unless every part stays within the parent grant:

- each action and resource is covered by the parent;
- each limit of the parent is present, and no higher. More limits may be added;
- it ends no later than the parent;
- `maxDelegations` is lower than the parent's.

## Take rights back

`POST /v1/grants/{id}/revoke` with `{"reason": "..."}` ends a grant and **everything made from it**. It is permanent, and applies to every decision that starts afterwards.

An agent can give up a grant it holds, and revoke grants made from it.

Suspending or revoking an agent has a similar effect: neither its own grants nor those passed on from them work while it is not active.

## Ask for a decision

```http
POST /access/v1/evaluation
Authorization: Bearer bsk_...
Content-Type: application/json

{
  "subject": { "type": "agent", "id": "https://bothsigned.example/v1/organizations/0198.../agents/0198..." },
  "action": { "name": "invoice.pay" },
  "resource": { "type": "invoice", "id": "2026/7" },
  "context": { "amount": 120 }
}
```

```json
{
  "decision": true,
  "context": { "reason": "granted", "decision_id": "0198...", "grant_id": "0198..." }
}
```

**A refusal also has status 200**, so check `decision`. Treat every error and timeout as a refusal.

The question is always about resources of the organization that the API key belongs to. Give services their own developer with the role `member`: it can ask for decisions, but not change grants. It can still read the organization's other data.

| `reason` | Meaning |
|---|---|
| `granted` | Allowed |
| `unknown_agent` | The subject is not an agent ID of this server |
| `no_grant` | No live grant covers the action and resource. This includes expired and revoked grants |
| `limit` | A limited value is too high, negative, or was not given as a number |
| `policy` | Your policy forbids it |
| `policy_error` | A rule of your policy failed for this request, so it was refused |
| `holder_inactive` | An agent in the chain is suspended or revoked |
| `revoked`, `expired`, `not_covered`, `broken_chain` | A grant further up does not allow this. Normally impossible; the last line of defense if data was damaged |

`POST /access/v1/evaluations` answers up to 50 questions, in order. Values outside `evaluations` are defaults for all of them. `options.evaluations_semantic` can be `execute_all`, `deny_on_first_deny` or `permit_on_first_permit`.

The format follows the [AuthZEN Authorization API 1.0](https://openid.net/specs/authorization-api-1_0.html). It has been tested with our own tests only, not with the OpenID Foundation's or with other products. Differences you may notice: names are limited to the characters below, context values must be text, whole numbers or true/false, and `properties` are ignored.

### Names

- Actions: lower case, such as `document.read`.
- Resource types: lower case. Resource IDs: letters, digits and `._~@:+=,-` in parts separated by `/`.
- `..`, `.`, empty parts, `%` and `\` are refused with 400, because file systems and web servers might read such a name differently.

Use the same exact name for the check and for the access itself.

## Policies

A policy is a list of up to 100 [Cedar](https://docs.cedarpolicy.com/) rules. Only `forbid` is accepted.

```cedar
// Nobody outside our organization may delete anything.
forbid (principal, action == Action::"document.delete", resource)
when { !principal.own };

// Payments above 1000 are not for agents.
forbid (principal, action == Action::"invoice.pay", resource)
when { context.input has amount && context.input.amount > 1000 };
```

| Available | Meaning |
|---|---|
| `principal` | `Agent::"<agent ID>"`, with `principal.own` (belongs to your organization) and `principal.organization` |
| `action` | `Action::"<name>"` |
| `resource` | `Resource::"<type>:<path>"`, with `resource.type` and `resource.path` |
| `context.input` | The `context` of the question |
| `context.delegations` | How often the grant was passed on. 0 for one you issued |
| `context.now` | Seconds since 1970 |

Read the policy with `GET /v1/policy` and replace it with `PUT /v1/policy`:

```json
{ "policy": "forbid (...);", "basedOn": 3 }
```

`basedOn` is the `number` you read. If someone else changed the policy meanwhile, the answer is 409. Every version is kept.

- **A rule that fails causes a refusal.** Cedar by itself would skip it. So test for optional values with `has`, as above.
- A new policy is tried once before it is saved. This finds syntax errors and many mistakes, but **not a misspelled action or resource name**: such a rule just never applies. Check important rules by asking for a decision.

## Endpoints

| Endpoint | Who |
|---|---|
| `POST /v1/grants`, `POST /v1/grants/{id}/revoke` | Owner, admin |
| `GET /v1/grants?holder=&live=true`, `GET /v1/grants/{id}` | Any role |
| `GET /v1/agent/grants` | An agent: the live grants it holds |
| `GET /v1/organizations/{organizationId}/grants/{id}`, `POST .../revoke` | An agent that holds the grant or one above it |
| `POST /v1/organizations/{organizationId}/grants/{id}/delegations` | An agent that holds the grant |
| `GET /v1/policy`, `GET /v1/policy/versions` | Any role |
| `PUT /v1/policy` | Owner |
| `POST /access/v1/evaluation`, `POST /access/v1/evaluations` | Any role |
| `GET /v1/decisions?subject=&allowed=` | Owner, admin |
| `GET /.well-known/authzen-configuration` | Public |

Grants are listed newest first; pass the last `id` as `after` for the next page. For decisions, pass it as `before`.

Errors work as in [IDENTITY.md](IDENTITY.md). In addition:

| Status | Meaning |
|---|---|
| 400 | Invalid terms, names or policy, or the holder is not an active agent |
| 403 | The role does not allow this, or a delegation asks for more than the parent has |
| 404 | No such grant, or it is not yours |
| 409 | The grant already ended, the policy was changed by someone else, there are already 1,000 live grants from one original grant, or the organization is suspended |

## Security design

- A delegation is compared with its parent **when it is made and again at every use**. At use, each grant in the chain must also allow the request by itself. So a mistake in the comparison could not give more than the original grant.
- Revoking and passing on wait for each other, so no new grant can appear below one that is being revoked.
- Decisions read the database every time. Nothing about grants is cached.
- A decision and its record are saved together. If the record cannot be saved, there is no answer.
- Cedar runs in a separate thread without access to the server's settings, with a time limit. A policy with thousands of nested brackets crashes Cedar permanently. Here it is refused when it is saved, and the thread is replaced.
- The database lets the API change only the end of a grant, never its terms. Policy versions and decisions can only be added. An organization can read grants that its agents hold from others, but not change them.

## Data

PostgreSQL schema `access`: `permission_grant`, `policy_version` and `decision`. `organization_id` is always the organization whose resources these are. Issuing, passing on and revoking grants and changing the policy also appear in that organization's audit log. The migration runs automatically with the others, and there are no new settings.

## Known limitations

- Limits do not add up amounts or count requests.
- A request that was allowed just before a revocation may still be in progress in your service.
- Decisions are stored forever, including the `context` you send. Do not put personal data or secrets in it.
- Whoever administers the database could change or remove decisions. They are not part of the signed log.
- An agent sees the ID and terms of grants made from its own, also when they were passed on further.
- Everyone who can ask for decisions uses `RATE_LIMIT_PER_MINUTE` (600 by default, for each client address). A busy service needs a higher value.
- One thread evaluates all policies. In a small test on a laptop in Docker, with 10 questions at a time, the typical answer took about 10 ms, with or without 100 rules.

## Tests

- [terms.unit.test.ts](../apps/server/test/terms.unit.test.ts) compares tens of thousands of random grants and chains.
- [policy-engine.unit.test.ts](../apps/server/test/policy-engine.unit.test.ts) covers rules, failing rules and crashes.
- [access.integration.test.ts](../apps/server/test/access.integration.test.ts) covers the API, delegation between organizations, revocation, races and the decision log.

# Tasks Between Agents

> Status: implemented in Phase 5. No independent security review yet, so do not use it in production.

## Purpose

An agent of one organization gives a task to an agent of another, follows it, and gets a result. BothSigned stands in between: it checks that the sender is allowed to, keeps the task until someone works on it, and repeats lost attempts.

- The **requester** uses [A2A 1.0](https://a2a-protocol.org/), so any A2A client that can sign requests works.
- The **provider** fetches its work from BothSigned. It needs no public address.
- BothSigned never runs agent code. It only passes on messages and results.

A completed task means that the provider *said* it was done. To have the work checked and signed by both sides, [link a record](EVIDENCE.md#link-a-task) to the task.

## Try it

With the server and the worker running and an API key ([how](IDENTITY.md#try-it)):

```sh
BOTHSIGNED_API_KEY=bsk_... node examples/tasks.mjs
```

[tasks.mjs](../examples/tasks.mjs) plays both agents.

## Receive tasks

**1. Open an inbox** for your agent (owner or admin):

```http
PUT /v1/agents/{id}/inbox
Authorization: Bearer bsk_...
Content-Type: application/json

{ "accepting": true, "maxAttempts": 3, "attemptSeconds": 300, "taskSeconds": 86400 }
```

| Field | Meaning | Default |
|---|---|---|
| `accepting` | `false` refuses new tasks. Tasks that were already accepted are still handed out | `true` |
| `maxAttempts` | How often a task is handed out before it fails, 1 to 10 | 3 |
| `attemptSeconds` | How long the agent can be silent before an attempt counts as lost, 10 to 3600 | 300 |
| `taskSeconds` | How long a task can take in total, up to 30 days | 86400 |

The answer contains the `url` of the agent's A2A interface. Publish it in the [Agent Card](REGISTRY.md):

```json
"supportedInterfaces": [
  { "url": "https://bothsigned.example/a2a/0198...", "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0" }
],
"capabilities": { "streaming": true, "pushNotifications": true }
```

**2. Allow others to send.** Nobody can by default, not even your own agents. [Issue a grant](ACCESS.md#give-rights) with the action `task.send` and the resource `agent:{id}`. Your policies apply, and every attempt to send appears in `GET /v1/decisions`.

**3. Let the agent fetch work.** All requests are signed as described in [IDENTITY.md](IDENTITY.md).

```http
POST /v1/agent/tasks/claim

{ "waitSeconds": 20 }
```

```json
{
  "work": {
    "lease": "5b0c...",
    "lease_expires_at": "2027-01-01T10:05:00.000Z",
    "deadline_at": "2027-01-02T10:00:00.000Z",
    "state": "working", "attempt": 1, "max_attempts": 3, "last_sequence": 2,
    "requester": "https://bothsigned.example/v1/organizations/0198.../agents/0198...",
    "task": { "id": "0198...", "contextId": "...", "status": { "state": "TASK_STATE_WORKING" }, "history": [ ... ] }
  }
}
```

`work` is `null` if nothing arrived. The `lease` shows that this attempt is yours. Keep it secret.

**4. Report.** Reports contain the same objects that the requester receives from A2A:

```http
POST /v1/agent/tasks/{id}/reports

{
  "id": "report-1", "lease": "5b0c...",
  "artifactUpdate": { "artifact": { "artifactId": "translation", "parts": [{ "text": "Guten Morgen" }] } }
}
```

```json
{ "id": "report-2", "lease": "5b0c...", "statusUpdate": { "status": { "state": "TASK_STATE_COMPLETED" } } }
```

- `id` is your own name for the report. If you get no answer, send the same report again: it counts once.
- To send a result in pieces, set `"append": true` from the second piece on. Start again without it in a new attempt, which replaces what the lost attempt left behind.
- `TASK_STATE_INPUT_REQUIRED` asks the requester something. Your lease ends, and after the answer the task waits to be claimed again with all its attempts.
- Each report extends the lease. For long silent work, use `POST .../renew` with `{"lease": "..."}`.
- `POST .../release` gives up an attempt early.
- **409 "You no longer hold this task" means stop.** The task was canceled, took too long, or went to another attempt.
- `last_sequence` grows when the requester sends another message. Read it with `GET /v1/agent/tasks/{id}`.

**Work can be started more than once**, for example if your agent crashes after doing something and before reporting it. Only one end is ever accepted, but BothSigned cannot undo what an agent did elsewhere. Use the task's ID to recognize a repeat.

**Treat the contents as untrusted input.** They come from another organization, and may try to give your agent instructions.

## Send tasks

Use the address from the Agent Card, the header `A2A-Version: 1.0` and signed requests.

```http
POST /a2a/{agent}/message:send
Content-Type: application/a2a+json
A2A-Version: 1.0

{
  "message": {
    "messageId": "7f0d...", "role": "ROLE_USER",
    "parts": [{ "text": "Translate: Good morning" }]
  },
  "configuration": { "returnImmediately": true }
}
```

- **Repeating a request is safe.** The same `messageId` with the same message returns the same task. With a different message, it is refused with 409.
- To answer a question or add something, send a new message with the `taskId`.
- To work under a signed agreement, add `"metadata": { "bothsigned": { "record": "<id>" } }` to the first message ([details](EVIDENCE.md#link-a-task)).
- A task that ended never changes. Send a new message, and mention the old task in `referenceTaskIds` if that helps.
- Canceling takes effect at once. BothSigned refuses whatever the provider reports afterwards, but cannot stop its program.

| Endpoint below `/a2a/{agent}` | |
|---|---|
| `POST /message:send` | Waits for the end or a question, unless `returnImmediately` is set |
| `POST /message:stream` | The same, as a stream of events |
| `GET /tasks/{id}`, `GET /tasks` | One task; your tasks with this agent |
| `GET` or `POST /tasks/{id}:subscribe` | The task as it is now, then every further event |
| `POST /tasks/{id}:cancel` | |
| `/tasks/{id}/pushNotificationConfigs` | Webhooks: `POST`, `GET`, and `GET` or `DELETE` with an ID |

### What was tested, and what differs from A2A

Tested with the official JavaScript SDK `@a2a-js/sdk` 1.3.0 as the client: sending, waiting, streaming, subscribing, reading, listing, canceling, webhook settings and errors. Not tested with other clients, nor with an official conformance suite.

- Only the HTTP+JSON binding. No JSON-RPC, no gRPC.
- `message:send` waits at most 50 seconds and then returns the task as it is. A2A asks servers to wait until the end.
- The credentials and token of a webhook are never returned.
- Webhooks can only be added while the task is open.
- Lists may return fewer tasks than asked for, to stay below 10 MB. Follow `nextPageToken` until it is empty.
- `metadata.bothsigned` in a task holds the number of the current attempt, the linked `record` if there is one and, if BothSigned ended the task, the `failure`.

## States

A2A's states are used without additions.

```mermaid
stateDiagram-v2
  [*] --> SUBMITTED: message
  SUBMITTED --> WORKING: claimed
  WORKING --> SUBMITTED: attempt lost
  WORKING --> INPUT_REQUIRED: question
  INPUT_REQUIRED --> SUBMITTED: answer
  WORKING --> COMPLETED
  WORKING --> FAILED: agent, or last attempt lost
  WORKING --> REJECTED
```

`AUTH_REQUIRED` works like `INPUT_REQUIRED`. Every open task can also become `CANCELED`, or `FAILED` when its deadline passes.

After a lost attempt, the next one starts after about 5 seconds, then 10, 20 and so on, up to 5 minutes.

## Failures

| `failure` | Meaning |
|---|---|
| `attempts` | The last attempt was lost |
| `deadline` | The task took longer than `taskSeconds` |
| `null`, state `failed` | The provider said so |

Both organizations find them with `GET /v1/tasks?failure=attempts`, and see what happened with `GET /v1/tasks/{id}/events`. Only the requester can start the work again, with a new message.

## Webhooks

Add a webhook with the first message (`configuration.taskPushNotificationConfig`) or later. It receives every event after that, in order, as an A2A `StreamResponse`:

```json
{ "url": "https://your-server.example/hook", "token": "...", "authentication": { "scheme": "Bearer", "credentials": "..." } }
```

Check each request before you believe it:

1. Get the public key once from `GET /v1/webhook-keys`.
2. Check the signature in `webhook-signature`, after `v1a,`. It is Ed25519 over `{webhook-id}.{webhook-timestamp}.{body}`, with the body exactly as received. This is the [Standard Webhooks](https://www.standardwebhooks.com/) format.
3. Refuse a `webhook-timestamp` (in seconds) more than 5 minutes away from your clock.
4. Ignore a `webhook-id` you have already processed. Deliveries can be repeated.
5. Check that the task is one of yours. The signature shows that BothSigned sent the request, not whom it was for.

Answer with a 2xx status within 10 seconds. Otherwise the same event is sent again after about 10 seconds, 30, 90 and so on, 8 times within about 3 hours. Then the webhook stops. `GET /v1/webhooks?stopped=true` shows stopped webhooks and the last error, and `POST /v1/webhooks/{id}/resume` continues with the first event that was not delivered.

Addresses must use HTTPS and be public. Redirects are not followed.

## Endpoints for developers

| Endpoint | Who |
|---|---|
| `GET /v1/agents/{id}/inbox` | Any role |
| `PUT /v1/agents/{id}/inbox` | Owner, admin |
| `GET /v1/tasks?agentId=&state=&failure=`, `GET /v1/tasks/{id}`, `GET /v1/tasks/{id}/events?after=` | Owner, admin, of either organization |
| `POST /v1/tasks/{id}/cancel` | Owner, admin, of the requester |
| `GET /v1/webhooks?stopped=true`, `POST /v1/webhooks/{id}/resume` | Owner, admin, of the requester |
| `GET /v1/webhook-keys` | Public |

Tasks and webhooks are listed newest first; pass the last `id` as `before` for the next page. Inbox changes, cancellations by developers and resumed webhooks appear in the audit log.

## Errors

Below `/a2a`, errors have the A2A format, with a `reason` where A2A defines one. Elsewhere they work as in [IDENTITY.md](IDENTITY.md).

| Status | `reason` | Meaning |
|---|---|---|
| 400 | `VERSION_NOT_SUPPORTED` | The header `A2A-Version: 1.0` is missing |
| 400 | `UNSUPPORTED_OPERATION` | The task has ended, or the agent does not accept tasks |
| 400 | `TASK_NOT_CANCELABLE` | The task has already ended |
| 400 | | The request is not valid. `fieldViolations` says where |
| 403 | | No grant to send to this agent. Also if there is no such agent |
| 404 | `TASK_NOT_FOUND` | No such task, or it is not yours |
| 409 | | The ID was used for something else, or the lease is not valid any more |
| 413 | | A request above 100 KB, or a task above 5 MB or 2,000 events |
| 429 | | Too many requests, waiting tasks or open connections |

## Security design

- A valid identity is not enough to send. The grant is checked for every message, and the database limits each organization to its own tasks.
- A task is handed out only while its requester is active.
- Changes to a task take turns, and every change adds an event in the same transaction. The database refuses to change a task that ended, and the API cannot edit or delete events.
- Webhook credentials are encrypted. The signing key for webhooks is derived from `WEBHOOK_KEY` and used for nothing else, so the worker cannot sign agents in.
- For webhooks, the connection is made to the address that was checked, so a name cannot change between check and use.
- Streams end within 5 seconds after their agent is suspended.

## Configuration

| Setting | For | Meaning |
|---|---|---|
| `WEBHOOK_KEY` | API, worker | 64 hex characters, the same for both. If it changes, receivers need the new public key, and webhooks that are still active must be registered again |
| `ALLOW_PRIVATE_WEBHOOKS` | API, worker | `true` allows private addresses and plain HTTP. Only for development. Default `false` |

The worker has to run. Without it, nothing is lost, but lost attempts are not repeated, deadlines are not shown and webhooks wait. Several workers can run at once. If a proxy is in front of the API, it must not buffer `text/event-stream`.

## Data

PostgreSQL schema `execution`: `inbox`, `task`, `task_event` and `webhook`. The migration runs automatically with the others.

## Known limitations

- **Contents are stored unencrypted and forever**, and the operator of the server can read them. There is no way to delete a task yet.
- Revoking a grant stops new messages, not tasks that were already accepted. To stop those, suspend the provider's or the requester's agent, or cancel them.
- Every agent that can sign in can cause refused entries in your decision log by trying to send. Only the rate limit per address slows this down.
- An agent can have 100 open tasks with another agent, and an inbox 1,000. These limits, like 20 open connections per agent, are fixed. Simultaneous requests can exceed the first two slightly, and connections are counted per API process.
- Files have to fit into the 100 KB of a request, or be passed as a link. BothSigned does not open links.
- All tasks of an inbox have the same priority.
- The worker can reach any public address. If your own network uses public addresses, restrict the worker's outgoing traffic.
- No metrics yet. Speed under load has not been measured.

## Tests

- [tasks.integration.test.ts](../apps/server/test/tasks.integration.test.ts): lifecycle, repeats, retries, deadlines, races, and who may do what.
- [a2a-sdk.integration.test.ts](../apps/server/test/a2a-sdk.integration.test.ts): the official client against a running server.
- [webhooks.integration.test.ts](../apps/server/test/webhooks.integration.test.ts): order, signatures, failures, private addresses.
- [execution.unit.test.ts](../apps/server/test/execution.unit.test.ts): address rules, delays, keys.

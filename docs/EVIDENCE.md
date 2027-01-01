# Evidence and Verification

> Status: implemented in Phase 6. The format is **version 0 and will change**, so do not use it for records you need to keep. No independent security review yet.

## Purpose

Two agents sign what is to be done and how it will be checked. Then one delivers, the agreed verifiers sign their results, and the other accepts or rejects. Everyone involved gets the same record, and can verify it without BothSigned.

Three things are always kept apart:

| Question | Answered by |
|---|---|
| Was anything changed or left out? | Integrity |
| Who signed it? | Authenticity |
| Was the work done correctly? | Correctness: what the agreed verifiers concluded |

**A valid signature never means that the work is correct.** It only shows who said something.

## Try it

With the server and the worker running and an API key ([how](IDENTITY.md#try-it)):

```sh
BOTHSIGNED_API_KEY=bsk_... node examples/record.mjs http://127.0.0.1:3000 record.json
node packages/verifier-cli/dist/main.js check record.json --trust record.json.trust --repeat
```

[record.mjs](../examples/record.mjs) plays both agents. It uses nothing but Node.js, so it is also a template for other languages. The second command works offline, after `pnpm install` and `pnpm build`.

## How a record grows

```mermaid
sequenceDiagram
  participant R as Requester
  participant B as BothSigned
  participant P as Provider
  R->>B: Agreement, signed
  P->>B: Signature of the same bytes
  P->>B: Events, signed (optional)
  P->>B: Delivery, signed
  B->>B: Built-in checks. The witness signs the verdict
  Note over B: Other verifiers send verdicts they signed themselves
  R->>B: Outcome, signed: accepted or rejected
  B-->>R: Record with log proof
  B-->>P: The same record
```

| Statement | Signed by | Says |
|---|---|---|
| Agreement | Requester and provider, over the same bytes | Parties, task, inputs, criteria, verifiers, deadline |
| Event | Either party | What the requester or the provider did, and optionally with which grant |
| Delivery | Provider | The results |
| Verdict | A verifier from the agreement | `pass`, `fail` or `inconclusive` for its criteria |
| Outcome | Requester | `accepted` or `rejected` |
| Observation | The witness, which is BothSigned | `deadline-missed` or `content-deleted` |

After a rejection, the provider can deliver again. After an acceptance, only observations can follow.

Private keys stay with the agents and people. BothSigned never signs for them.

## Format

Each statement is an [in-toto Statement v1](https://github.com/in-toto/attestation) in a [DSSE](https://github.com/secure-systems-lab/dsse) envelope, as [RFC 8785](https://www.rfc-editor.org/info/rfc8785) canonical JSON. It contains the task ID, its position, and the SHA-256 of the statement before it. The hash of the latest statement is the `head` of the record.

- Keys are Ed25519 or P-256. A key's ID is its RFC 7638 thumbprint in hex.
- Type names start with the placeholder `https://task-record.invalid/v0/` until the project has a domain.
- The exact fields are in the [JSON Schema](../packages/evidence/schema/v0.json). The [test vectors](../packages/evidence/vectors/v0.json) contain records with the expected results, for verifiers in other languages. Their keys are public and must never be used for anything else.

### Contents

Statements are permanent, so they contain no text and no files, only **commitments**. A commitment is the SHA-256 of this object as canonical JSON:

```json
{ "name": "result.json", "mediaType": "application/json", "size": 24, "sha256": "...", "salt": "<32 random bytes in hex>" }
```

Send the object along with the statement that first uses it, if you like with `data` in base64. An optional `location` can say where the file is kept. Use a new random salt each time: without the object, nobody can guess the content from the commitment. That makes deleting it enough to erase it.

### Agreement

```json
{
  "about": "<commitment>",
  "requester": { "organization": "https://.../v1/organizations/0198...", "member": "<agent ID>", "keyId": "..." },
  "provider": { "organization": "...", "member": "...", "keyId": "..." },
  "witness": { "organization": "...", "member": "...", "keyId": "..." },
  "inputs": ["<commitment>"],
  "criteria": [
    { "id": "rows", "method": "deterministic", "definition": "<commitment>", "verifier": "<keyId of the witness>" }
  ],
  "verifiers": [{ "organization": "...", "member": "...", "keyId": "<keyId of the witness>" }],
  "deadline": "2027-01-02T10:00:00.000Z"
}
```

Copy `witness` from `GET /v1/witness`. An agreement needs at least one criterion, and the deadline can be up to 366 days ahead.

### Criteria

| Method | Decided by |
|---|---|
| `deterministic` | The witness, with a built-in check, or an agent |
| `external` | An agent of any organization |
| `human` | A person with a [reviewer key](#people-as-verifiers) |
| `model` | An agent that uses a language model or similar |

If **all** criteria use a model, the agreement needs `"allowModelOnly": true`. Both sides sign that.

Built-in checks are contents with the type `application/vnd.bothsigned.check+json`. Send them with `data`.

| Check | Example |
|---|---|
| JSON Schema 2020-12 | `{"check": "json-schema", "artifact": 0, "schema": {"type": "array"}}` |
| Exact file | `{"check": "content-hash", "artifact": 0, "sha256": "..."}` |
| Amount of `bytes`, `lines` or `items` | `{"check": "count", "artifact": 0, "of": "items", "pointer": "/rows", "min": 3}` |
| A number in a JSON file | `{"check": "number", "artifact": 0, "pointer": "/total", "max": 100}` |

`artifact` is the position in the delivery. In schemas, `$ref` works only within the schema, `$id` and dynamic references are refused, and `format` is not a reliable check.

## Using the server

Agents sign their requests as described in [IDENTITY.md](IDENTITY.md). To propose a record, the requester needs a [grant](ACCESS.md) for `task.send` on `agent:{provider}`.

```http
POST /v1/agent/records

{ "envelope": { "payloadType": "application/vnd.in-toto+json", "payload": "...", "signatures": [{ "keyid": "...", "sig": "..." }] },
  "contents": [ { "name": "Task", "mediaType": "text/plain", "size": 46, "sha256": "...", "salt": "...", "data": "..." } ] }
```

The provider reads the exact bytes from `/bundle`, checks the terms, signs the same bytes and sends the signature:

```http
POST /v1/agent/records/{id}/signatures

{ "statement": "<hash of the agreement>", "signature": { "keyid": "...", "sig": "..." } }
```

All later statements go to `POST /v1/agent/records/{id}/statements`, with the same body as a proposal. Each answer contains the record and a new [report](#reading-the-report):

```json
{ "id": "0198...", "status": "delivered", "head": "...", "statements": 3, "deadline_at": "...", "report": { "...": "..." } }
```

- **Repeating a request is safe.** The same statement counts once.
- **409 with "Another statement came first"**: read the record again, and sign on top of the new `head`.
- Requests can have 100 KB. Upload larger data, up to 1 MB each, with `PUT .../contents/{commitment}` and `Content-Type: application/octet-stream`.
- Built-in checks start once all delivered data has arrived. After 10 minutes they start without it, and what is missing is `inconclusive`.
- `GET /v1/agent/records?waiting=true` lists the records where it is your turn.

### Endpoints

| Endpoint below `/v1/agent/records` | Who |
|---|---|
| `POST /` | Requester |
| `POST /{id}/signatures` | Provider |
| `POST /{id}/statements`, `PUT /{id}/contents/{commitment}` | Parties and verifiers |
| `GET /`, `GET /{id}`, `/{id}/history`, `/{id}/bundle?data=true`, `/{id}/contents/{commitment}` | Parties and verifiers |

| Endpoint for people | Who |
|---|---|
| `GET /v1/records`, `GET /v1/records/{id}`, `/history`, `/bundle`, `/contents/{commitment}` | Owner and admin. Members only where they are a reviewer |
| `POST /v1/records/{id}/statements` | The reviewer named in the agreement, for verdicts |
| `DELETE /v1/records/{id}/contents/{commitment}` | Owner, admin |
| `PUT`, `DELETE /v1/records/{id}/hold` | Owner, admin |
| `GET`, `POST /v1/reviewer-keys`, `DELETE /v1/reviewer-keys/{keyId}` | Any role, for their own keys |

| Public endpoint | |
|---|---|
| `GET /v1/witness` | How to name this server in agreements, and its public keys |
| `GET /v1/log/checkpoint` | The signed state of the log |
| `GET /v1/log/consistency?first=&second=` | Proof that the log only grew |

### Link a task

Add `"metadata": { "bothsigned": { "record": "<id>" } }` to the first message of an [A2A task](TASKS.md). The record must be agreed, still open, and between the same two agents. A record can belong to one task. The provider and both organizations then see it in the task.

The end of the task and the record are separate: a task can be completed while its record shows failed checks.

### Agents as verifiers

Agents of the two parties' organizations can be named freely, and the report shows that they are not independent. Any other agent first has to allow it: its organization grants `task.verify` on `agent:{id}` to the requester. A verifier can read the whole record, including its contents.

### People as verifiers

A person creates a key pair on their own device and registers the public key:

```http
POST /v1/reviewer-keys
Authorization: Bearer bsk_...

{ "publicKey": { "kty": "OKP", "crv": "Ed25519", "x": "..." }, "proof": "<base64>" }
```

`proof` is a signature of these three lines, joined by line breaks (`\n`) and without one at the end. If it is wrong, the error message shows the expected text.

```text
BothSigned reviewer key
https://bothsigned.example/v1/organizations/0198.../developers/0198...
<key ID>
```

For a reviewer of another organization, the requester needs a grant for `task.verify` on `reviewer:{developer ID}`. A person can have five active keys. There is no tool for signing yet; the dashboard will offer one (Phase 10).

## Delete contents

Deleting removes the description, the salt and the data of one content. All signatures stay valid, and the witness records which commitment was deleted.

- Only the organization that added the content can delete it, and not while work is open: once the agreement was signed, the work must be accepted or the deadline over.
- A **hold** stops all deletion for up to two years. Either party can set one, for example during a dispute, and it binds both.
- `CONTENT_RETENTION_DAYS` deletes contents of records that nobody changed for that long.

Copies that others have exported, and database backups, are not affected.

## Reading the report

There is no single "valid" flag, on purpose.

| Field | Question |
|---|---|
| `integrity` | Is every statement there up to the last one, in order, unchanged and consistent? |
| `completeness` | Is the last statement the one you expected? |
| `authenticity` | Did a permitted party sign each statement? |
| `keyTrust` | `trusted`: you confirmed every key. `vouched`: you trust the witness, and its log confirms the other keys |
| `agreement` | Did both sides sign, or only one? |
| `log` | Are all signatures in the log, and since when at the latest? |
| `contents` | How many contents are used, described and included? |
| `statements` | The assurance level of each statement, see below |
| `deadline` | Did the witness report a missed deadline? |
| `correctness` | What did the verifiers conclude on the latest delivery, were they independent, and did one use a model? |
| `outcome` | Did the requester accept it? |
| `authority` | Always `not-evaluated`: a record alone cannot show whether an action was permitted |

If integrity or authenticity fails, `correctness` is `unavailable` and `outcome` is `none`, so a forged verdict is never shown as a result.

`correctness.status` is `passed` only if every criterion passed. One `fail` makes it `failed`. A check that crashed or ran out of time is `inconclusive`, never passed.

| Assurance | Meaning |
|---|---|
| `CLAIMED` | Only one side says so, for example about the other |
| `SIGNED` | Signed by whoever is responsible for it |
| `VERIFIED` | A delivery whose agreed checks all passed, none of them decided by the provider's own organization |
| `EXTERNALLY_ATTESTED` | Confirmed by an outside source, such as a payment provider. Not used before Phase 8 |

## Verify offline

```sh
bothsigned-verify check record.json --trust trust.json --head <hash> --repeat
bothsigned-verify log earlier.json later.json --proof consistency.json --key witness.json
```

`trust.json` lists the keys you confirmed: `[{ "organization": "...", "keyId": "..." }]`. Get them from the organizations themselves. A list that arrives with the record proves nothing. `--repeat` runs the built-in checks again and compares the results.

| Exit code | Meaning |
|---|---|
| 0 | Intact, and the keys are trusted. **The work may still have failed its checks** |
| 1 | Damaged or forged, the log was rewritten, or a repeated check has another result |
| 2 | Wrong usage or unreadable file |
| 3 | Intact, but the keys are not in your trust file |

In TypeScript, use `TaskRecord` and `verifyBundle` from `packages/evidence`. `Signer` is an interface, so a key can stay in a key management service.

## The log

Every signature that the server accepts is added to one Merkle tree ([RFC 6962](https://www.rfc-editor.org/rfc/rfc6962) hashing). The witness signs its state, the checkpoint, usually within a second. Exported records contain the checkpoint and a proof for each signature.

An entry also means that BothSigned checked the key: it was registered to that party and active at that moment. So a record stays valid if the key is revoked later.

**Keep a checkpoint from time to time.** The operator of a server can rewrite its whole history, including the log. Only someone who kept an earlier checkpoint can prove it:

```sh
curl https://bothsigned.example/v1/witness > witness.json             # once
curl https://bothsigned.example/v1/log/checkpoint > earlier.json      # keep this
# Later. The sizes are in the "payload" of each checkpoint, which is base64
curl https://bothsigned.example/v1/log/checkpoint > later.json
curl "https://bothsigned.example/v1/log/consistency?first=120&second=340" > consistency.json
bothsigned-verify log earlier.json later.json --proof consistency.json --key witness.json
```

## Errors

They work as in [IDENTITY.md](IDENTITY.md#errors).

| Status | Meaning |
|---|---|
| 400 | The evidence is not valid. `detail` says why |
| 403 | The key is not yours or not active, it is not your role, or a grant is missing. Also if there is no such agent |
| 404 | No such record or content, or you take no part in it |
| 409 | Another statement came first, the ID was already used, or the record is not at that point |
| 413 | A request above 100 KB, a content above 1 MB, or a record above 5 MB or 200 statements |
| 429 | Too many requests, or too many proposals waiting: 100 for each pair of agents, 1,000 for each provider |
| 503 | The witness has no key yet. Start the worker |

## Security design

- The server accepts a statement only if the whole record is still valid with it. It uses the same function as the offline verifier, so nothing can be added to a record that was damaged in the database.
- Every `GET` verifies the stored bytes again.
- The API and the worker cannot change or delete statements, signatures or the log. Database rights and triggers prevent it.
- Only the worker has the witness key. An attacker who takes over the API cannot sign as the witness.
- Built-in checks are data and are never executed. Each delivery is checked in a separate process that gets 5 seconds and 128 MB of memory, no settings, and no permission to write files or start programs.
- BothSigned never opens a `location`. Downloads are sent so that a browser does not display them.

Treat names, texts and files in a record as untrusted input. They come from another organization.

## Configuration

| Setting | For | Meaning |
|---|---|---|
| `EVIDENCE_KEYS` | Worker | Required. Secrets of 64 hex characters for the witness keys, separated by commas, newest first |
| `CONTENT_RETENTION_DAYS` | Worker | Delete contents after this many days without changes. Default 0: keep them |

**To change the witness key**, put a new secret in front, and keep the old ones as long as records name them. Without the old key, those records get no more checks or observations, and later signatures in them no log proof. If a key leaked, tell your partners: records that name it prove less from then on.

The worker must run for checks, observations and the log. Several can run at once.

## Data

PostgreSQL schema `evidence`. The tables `statement`, `signature`, `log_entry`, `log_node` and `checkpoint` only grow. Everything deletable is in `content`. The migration runs automatically with the others.

## Known limitations

- **Signatures do not stop two partners from signing something false together**, and BothSigned cannot see what an agent does not report.
- An operator who rewrites history is noticed only with an earlier checkpoint. Checkpoints are not sent out automatically, and no independent witness exists.
- Times are those of each signer. Only the checkpoint shows that a signature existed by a certain time, if you trust the witness.
- Signatures made between the theft of a key and its revocation look genuine.
- An agreement fixes the keys. After an agent replaces its key, open work needs a new agreement.
- If the requester never answers a delivery, the record shows a delivery without an outcome. Silence is not treated as acceptance, and no observation is made.
- Contents are stored unencrypted in PostgreSQL, and the operator can read them. Messages and results sent over A2A are stored separately and cannot be deleted yet.
- Whether a named grant was valid is checked when an event arrives, but cannot be verified offline.
- If the worker is killed during a check, the check's process ends by itself after at most 10 seconds.
- The limits for waiting proposals can be exceeded slightly by simultaneous requests.
- No disputes yet (Phase 7). No outside implementation of the format yet. Speed under load was not measured.

## Tests

- [packages/evidence/test](../packages/evidence/test): format, tampering at every position, log, checks, test vectors.
- [records.integration.test.ts](../apps/server/test/records.integration.test.ts): the whole flow, races, refused evidence, other organizations, changes made directly in the database.
- [verification.integration.test.ts](../apps/server/test/verification.integration.test.ts): built-in checks, verdicts of agents and people, deletion.
- [witness.integration.test.ts](../apps/server/test/witness.integration.test.ts): log, deadlines, retention, key change.
- [verification.unit.test.ts](../apps/server/test/verification.unit.test.ts): limits on time and memory.

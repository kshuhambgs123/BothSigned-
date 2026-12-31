# Evidence Library and Verifier

> Status: implemented as **format version 0**, which is unstable. Do not store records you need to keep. There is no server API for it yet (Phase 6).

## Purpose

`packages/evidence` creates and checks a task record. It has no server or database dependency. `packages/verifier-cli` is a command-line wrapper around it.

## Format

A bundle is a JSON file:

| Field | Content |
|---|---|
| `format`, `version` | `"task-record-bundle"`, `0` |
| `keys` | Public keys as JWK: Ed25519 or P-256 |
| `envelopes` | Ordered list of [DSSE](https://github.com/secure-systems-lab/dsse) envelopes, each holding an [in-toto Statement v1](https://github.com/in-toto/attestation) |

| Statement | Must be signed by | Main content |
|---|---|---|
| Agreement | Requester and provider, over the same bytes | Parties, inputs by hash, acceptance criteria, permitted verifiers, deadline |
| Delivery | Provider | Artifacts by hash |
| Verdict | A verifier named in the agreement | One result for each criterion |
| Outcome | Requester | Accepted or rejected |

Every statement carries the task ID, a sequence number, and the SHA-256 hash of the previous statement's payload. Payloads must be [RFC 8785](https://www.rfc-editor.org/info/rfc8785) canonical JSON. A key's ID is its RFC 7638 thumbprint in hex, so an ID cannot be moved to another key.

Statement type names use the placeholder `https://task-record.invalid/v0/` until the project controls a domain for its name.

## Using it

```ts
import { generateSigner, TaskRecord, verifyBundle } from '@bothsigned/evidence';

const record = await TaskRecord.propose(taskId, terms, requesterSigner, new Date().toISOString());
await record.countersign(providerSigner);
await record.deliver(artifacts, providerSigner, new Date().toISOString());
await record.verdict(results, verifierSigner, new Date().toISOString());
await record.outcome('accepted', requesterSigner, new Date().toISOString());

const report = verifyBundle(record.toBundle(), { trustedKeys, expectedHead: record.head });
```

`Signer` is an interface, so a key can stay inside a key management service. `generateSigner` keeps the key in memory and does not save it.

## Reading the report

There is no single "valid" flag, on purpose.

| Field | Question |
|---|---|
| `integrity` | Is every record present up to the last one, in order, unchanged and consistent? |
| `completeness` | Is the last record the one you expected? Only checked if you pass `expectedHead` |
| `authenticity` | Did a permitted party sign each record? |
| `keyTrust` | Have **you** confirmed that these keys belong to these organizations? |
| `agreement` | Did both sides sign, or only one? |
| `correctness` | What did the verifier conclude, was it independent, and did it use a model? |
| `outcome` | Did the requester accept the latest delivery? |
| `authority` | Always `not-evaluated` until grants exist (Phase 4) |

If integrity or authenticity fails, `correctness` is `unavailable` and `outcome` is `none`, so a forged verdict is never shown as a result.

## Command line

| Exit code | Meaning |
|---|---|
| 0 | The record is intact and its keys are trusted. **The work may still have failed its checks** |
| 1 | The record is damaged or forged |
| 2 | Wrong usage or unreadable file |
| 3 | Intact, but the keys are not in your trust file |

Get trust files directly from the organizations concerned. A trust file that arrives with the bundle proves nothing.

## Known limits

- **Anyone can create a perfect bundle with invented names.** Only `keyTrust` protects against this.
- Records removed from the end cannot be noticed without `expectedHead`.
- Times come from each signer's own clock and prove nothing.
- Key revocation is not handled yet (Phase 2).
- If several permitted verifiers give a verdict on the same delivery, the latest one is reported.
- The library records verdicts. It does not run checks yet (Phase 6).
- Disputes are not part of the format yet (Phase 7).
- Titles, names, notes and reasons are stored in readable form. Do not put personal or confidential data in them. Salted commitments are planned for Phase 6.

## Test vectors

`packages/evidence/vectors/v0.json` holds bundles with their expected reports, for writing a verifier in another language. The keys are derived from public labels and must never be used for anything else.

# ADR-0014: Evidence and verification

- Status: Accepted (founder go-ahead for Phase 6, 2027-01-01)
- Date: 2027-01-01

## Context

Phase 6 turns the evidence library of Phase 1 into a service. [ADR-0003](0003-evidence-format.md) chose the format and asked for a second look now. [ADR-0012](0012-tamper-evidence-and-erasure.md) asked for records that stay verifiable after their contents are deleted.

## Formats looked at again

| Format | State on 2027-01-01 | Decision |
|---|---|---|
| [Agent Action Capsule](https://datatracker.ietf.org/doc/draft-mih-scitt-agent-action-capsule/) | Still an individual draft, revision 07 of 2026-12-20, and still changing | Not a base. A capsule can be attached as content |
| [TRACE](https://raw.githubusercontent.com/agentrust-io/trace-spec/main/README.md) | Version 0.2, developer preview. About the runtime of one agent | Same |
| [SCITT, RFC 9943](https://www.rfc-editor.org/rfc/rfc9943.html) | Published June 2026. Transparency for statements with a single issuer, in COSE | Not a base, because an agreement has two signers. Our log is built the same way, so statements could be registered with such a service later |

So the format stays: DSSE envelopes with in-toto statements.

## Decision

**Records**

- A record belongs to two agents and the verifiers they name. It starts with an agreement, before any work. An A2A task can point to an agreed record.
- Each agent signs on its own machine. The server never sees a private key of an agent or a person.
- The server uses the same library function as the offline verifier to decide whether a statement may be added. There is one set of rules.
- A statement names the hash of the one before it. If two arrive together, the second is refused and has to be signed again on top of the first.

**Contents**

- Statements contain no free text and no plain hashes of contents. They contain *commitments*: the SHA-256 of a small canonical JSON object with the content's name, type, size, hash and a random 32-byte salt. That object is the *opening*.
- Openings and data live in their own table and can be deleted. Without the salt, a commitment reveals nothing, and the signatures still verify.
- BothSigned signs an observation for each deletion.

**Keys of BothSigned**

- BothSigned takes part as a *witness*. Only the worker has the witness key, from `EVIDENCE_KEYS`. It is not the key for access tokens or webhooks.
- The witness signs results of built-in checks, missed deadlines, deletions and checkpoints. Nothing else.

**Log**

- Every signature the server accepted becomes an entry in one Merkle tree for the whole deployment (RFC 6962 hashing). The entry holds the hash of the statement and the ID of the key.
- The worker signs a checkpoint after each batch. Exported records contain the checkpoint and proofs that their signatures are in it.
- The server accepts a signature only from a key that is registered and active at that moment. So an entry also means: BothSigned vouches that this key belonged to this party then. A key revoked later does not undo older entries.

**Checks**

- Acceptance criteria are part of the agreement, each with a commitment to its exact definition, a method and the one verifier that decides it.
- Built-in checks are data, not code: JSON Schema, content hash, counts and numeric limits. Each delivery is checked in a new process with limits on time and memory, without settings, and without permission to write files or start programs. A thread would not do: when one ran out of memory in our tests, it ended the whole server, and Node.js could not always stop it. Everything that goes wrong there gives "inconclusive", never "pass".
- The code of the checks is in the evidence library, so anyone with the contents can repeat them offline.
- Agents of any organization can be verifiers. So can people, with a key of their own.
- Anything that needs to run a delivered program is done by an external verifier, on its own machines.
- An agreement in which all criteria rely on a model must say so explicitly.

## Alternatives

- Letting BothSigned sign for the agents: simpler to use, but then the records prove only what BothSigned says.
- Plain hashes of contents: a short or predictable content can be guessed from its hash, even after deletion.
- A linear hash chain for the deployment: proving that one statement is in it would need all later entries.
- Ajv for JSON Schema: it turns schemas into code and runs it. Schemas come from strangers, so an interpreter is used (`@cfworker/json-schema`).

## Consequences

- Both agents must be able to sign and hash canonical JSON. The SDK (Phase 9) will do this for them.
- An agreement fixes the keys. An agent that replaces its key needs a new agreement for open work.
- Statements that arrive at the same time must be signed again. This is rare, because the parties take turns.
- An operator can still rewrite the log. Only someone who kept an earlier checkpoint can show it.

## Revisit when

An IETF or Linux Foundation format covers agreements with two signers, or users ask for independent witnesses.

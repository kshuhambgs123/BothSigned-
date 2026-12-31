# Product Vision

> This describes the goal. [PROJECT_STATUS](../PROJECT_STATUS.md) lists what exists.
> The project was first called NEXUS. See [ADR-0011](DECISIONS/0011-project-name.md).

## The problem

When an agent run by one organization does work for another, each side is left with its own logs. If they later disagree about what was asked for, what was delivered, or whether it was good enough, neither side's logs settle the question, because each could have edited its own.

Identity, discovery, access control and payments for agents are being addressed by existing standards and products. What remains weak is the part after "this agent is who it says it is, and it was allowed to act": a shared record of the work itself.

## What BothSigned is

BothSigned is self-hostable, open-source infrastructure that gives two organizations one verifiable record of a delegated task:

1. **Agreement.** Both sides sign the same task and the same acceptance criteria before work starts.
2. **Authority.** Every action refers to the grant that allowed it. A delegated grant can never exceed its parent.
3. **Delivery.** The provider signs what it delivered, by content hash.
4. **Verdict.** Deterministic checks, an independent verifier or a person evaluates the delivery against the agreed criteria, and the result is signed.
5. **Outcome.** The requester accepts, rejects or disputes. Either side can export the whole record, and a third party can check it offline without trusting BothSigned.

Reputation is built only from these records.

## What a record does and does not prove

| Property | Question | How it is established |
|---|---|---|
| Authenticity | Which key signed this? | Signature check |
| Integrity | Has it changed since? | Hash and signature check |
| Correctness | Did the work meet the agreed criteria? | A verdict, which names who checked, how, and against what |

A valid signature never implies that a task was done correctly. The API, SDK and dashboard must show these three properties separately.

## Who it is for

- **First:** engineering teams whose agents delegate work to, or accept work from, another organization, where the result can be checked objectively (code, structured data, documents with a schema).
- **Later:** platform teams that need an audit record across internal agents, and marketplaces that need outcome data.

## Principles

1. Reuse open standards. Build only what is missing.
2. The self-hosted core is complete and useful without any hosted service.
3. No dependency on an AI model, agent framework or blockchain.
4. Records can be verified without the BothSigned server that produced them.
5. Agents keep their own private keys.
6. Deterministic checks come before model judgment.
7. Personal data stays out of append-only storage.
8. Limits are stated wherever a guarantee is stated.

## What success looks like

Adoption has to be earned. The early signs worth measuring are:

- two independent organizations complete a countersigned task without help from the maintainers;
- someone outside the project writes a verifier in another language that passes the published test vectors;
- at least one exported record is used to settle a real disagreement.

# Changelog

This file follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Changed

- **The format of records (version 0) is not compatible with earlier versions.** Statements contain salted commitments instead of names, texts and hashes.
- A public identity shows `verified_domains` instead of `verified`.

### Added

- Signed records on the server: agreement by both sides, events, delivery, verdicts and outcome, each verified before it is accepted.
- Built-in checks (JSON Schema, hash, count, number), run in a separate process with limits. Verdicts by other agents and by people with their own keys.
- A Merkle log of all signatures with signed checkpoints, and public proofs that it only grew.
- Contents of records can be deleted, held, or removed after a configured time, while the signatures stay valid.
- A2A tasks can be linked to a record.
- `bothsigned-verify` checks log proofs, compares checkpoints and repeats built-in checks.
- New required setting for the worker: `EVIDENCE_KEYS`. New optional setting: `CONTENT_RETENTION_DAYS`.
- Tasks between agents over A2A 1.0 (HTTP+JSON), with streaming, and endpoints for agents to fetch work without a public address.
- Attempts with a time limit, retries, deadlines, cancellation and a permanent history for each task.
- Signed webhooks that resume where they stopped.
- New required setting for the API and the worker: `WEBHOOK_KEY`.
- Grants with actions, resources, limits and an end date. Agents can pass on part of a grant, and revoking one ends everything made from it.
- Organization policies written in Cedar, which can only forbid.
- Access decisions in the AuthZEN 1.0 format, with a log of every decision.
- Agent registry: publish, version, withdraw and search A2A 1.0 Agent Cards.
- Domain verification with a DNS record.
- Organizations, developers with roles, API keys, agents and an audit log.
- Agent key registration with proof of possession, rotation with an overlap, and immediate revocation.
- Agent sign-in with OAuth `private_key_jwt` and DPoP-bound access tokens.
- Admin commands, rate limiting and an example client.
- Operator commands to replace a lost API key and to withdraw a leaked server key at once.
- OpenAPI 3.1 document at `/v1/openapi.json`, generated from the code.
- The server refuses to start if `PUBLIC_URL` changes after agents were registered.
- New required settings: `PUBLIC_URL` and `KEY_ENCRYPTION_KEY`.
- Evidence library: signed and countersigned task records, with offline verification and test vectors. The format is version 0 and will change.
- `bothsigned-verify` command to check a record or create sample records.
- API and worker processes with health checks, structured logs and problem-details errors.
- PostgreSQL migrations, tenant isolation through row-level security, and a transactional outbox.
- Docker Compose setup, CI pipeline and project documentation.

# Changelog

This file follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- Organizations, developers with roles, API keys, agents and an audit log.
- Agent key registration with proof of possession, rotation with an overlap, and immediate revocation.
- Agent sign-in with OAuth `private_key_jwt` and DPoP-bound access tokens.
- Admin commands, rate limiting and an example client.
- New required settings: `PUBLIC_URL` and `KEY_ENCRYPTION_KEY`.
- Evidence library: signed and countersigned task records, with offline verification and test vectors. The format is version 0 and will change.
- `bothsigned-verify` command to check a record or create sample records.
- API and worker processes with health checks, structured logs and problem-details errors.
- PostgreSQL migrations, tenant isolation through row-level security, and a transactional outbox.
- Docker Compose setup, CI pipeline and project documentation.

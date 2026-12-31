# Changelog

This file follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- Evidence library: signed and countersigned task records, with offline verification and test vectors. The format is version 0 and will change.
- `bothsigned-verify` command to check a record or create sample records.
- API and worker processes with health checks, structured logs and problem-details errors.
- PostgreSQL migrations, tenant isolation through row-level security, and a transactional outbox.
- Docker Compose setup, CI pipeline and project documentation.

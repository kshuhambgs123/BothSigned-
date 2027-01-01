# ADR-0008: Background work

- Status: Accepted (founder go-ahead for Phase 1, 2026-12-31). For tasks and webhooks, changed by [ADR-0013](0013-tasks.md)
- Date: 2026-12-31

## Context
Writing to PostgreSQL and then to a queue can lose events if the process stops in between. Redis 8 and later is offered under RSALv2, SSPLv1 or AGPLv3.

## Decision
- Events are written to an outbox table in the same transaction as the change, then published by the worker.
- BullMQ handles delays, retries and dead letters. Handlers are idempotent.
- Valkey (BSD-3-Clause) is the default store. Compatible Redis versions should work, and we will say which we test.

## Alternatives
- PostgreSQL only, through BullMQ's newer PostgreSQL backend: one less service, but maturity is unverified. Test in Phase 1.
- Kafka or NATS: more to operate than current needs justify.

## Consequences
Publishing is slightly delayed by the outbox, and delivery is at least once. If Valkey is lost, queues are rebuilt from PostgreSQL.

## Revisit when
The PostgreSQL backend proves reliable, or measured volume exceeds this design.

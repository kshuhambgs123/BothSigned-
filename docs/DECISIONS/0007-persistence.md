# ADR-0007: Kysely and SQL migrations

- Status: Accepted (founder go-ahead for Phase 1, 2026-12-31)
- Date: 2026-12-31

## Context
The design relies on row-level security, per-transaction settings, restricted roles, partial indexes and append-only tables. These need direct control over SQL.

## Decision
Kysely for typed queries, and forward-only migrations written in SQL and reviewed as SQL. Table types are kept in one file, and an integration test checks their columns against the migrated database. Generate them once the number of tables makes that worthwhile.

## Alternatives
- Prisma 8: excellent tooling, but a further layer between us and transactions, roles and policies.
- Drizzle 0.45: close to SQL and a reasonable second choice.
- TypeORM: familiar to NestJS users, but entity-driven behavior hides queries.

## Consequences
More SQL to write. Kysely is below version 1.0, so breaking changes are possible. Queries stay inside repository classes to limit the effect.

## Revisit when
Kysely gets in the way of row-level security or restricted roles. Phase 1 tests showed no such problem.

# ADR-0006: Tenant isolation

- Status: Accepted (founder go-ahead for Phase 1, 2026-12-31)
- Date: 2026-12-31

## Context
Access to another tenant's objects tops the OWASP API risk list. One forgotten filter is enough to cause it. Some records, such as tasks, legitimately belong to two organizations.

## Decision
- Shared schema with `organization_id` on every tenant-owned row.
- The application scopes every query, and PostgreSQL row-level security enforces the same rule independently.
- The application role does not own the tables and cannot bypass row-level security.
- The tenant is set per transaction (`SET LOCAL`), so pooled connections cannot carry it over.
- Shared records use a participant table with explicit roles.

## Alternatives
- A schema or database per tenant: stronger separation, but harder migrations, and awkward for shared tasks. Self-hosters who need full separation can run separate deployments.

## Consequences
Every request runs in a transaction. Migrations use a different role. CI fails if a tenant table lacks a policy.

## Revisit when
Measurements show unacceptable policy cost.

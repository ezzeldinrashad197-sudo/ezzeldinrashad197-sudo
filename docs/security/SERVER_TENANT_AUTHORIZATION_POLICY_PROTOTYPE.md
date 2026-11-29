# Server Tenant Authorization Policy Prototype

- Status: pure policy prototype; not wired into Express routes.
- Module: `src/server/tenantAuthorization.ts`.
- Tests: `scripts/test-tenant-api-policy.ts`.
- CI: Gate 5.6.

## Policy sequence

1. Require authenticated UID and requested project ID.
2. Load the authoritative UID profile from a trusted server repository.
3. Require active user profile and explicit business tenant assignment.
4. Load the tenant registry record and require active status.
5. Load the authoritative project record and require active status.
6. Compare project.tenantId to user.tenantId before checking projectScope.
7. Require tenant_admin or explicit project membership within the same tenant.
8. Deny platform_admin until a separately audited platform access flow exists.

The function accepts no tenant, role, or project-scope values from caller payloads. Its repository interface is intended to be backed by trusted server-side data access.

## Scope and limitation

The module is not imported by `server.ts`, does not call Firestore, and does not protect any current API route. Its tests use controlled in-memory fixtures to verify policy decisions only. It is not an API integration test, not live authorization evidence, and not a production release gate by itself.

Before integration, implement and test a Firestore-backed repository, validate current profile/project schemas, resolve legacy roles, and add Express API integration tests for metrics, AI insights, jobs, exports, identity linking, and operational endpoints. Do not add tenant enforcement to production routes until migration inventory and security-baseline review are approved.

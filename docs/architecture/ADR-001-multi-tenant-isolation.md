# ADR-001: Multi-Tenant Isolation

- Status: Accepted as product direction; implementation pending.
- Date: 2026-11-29
- Scope: StructuSight Enterprise v3

## Decision

StructuSight will be designed as a multi-tenant platform. Innovo Build is the first tenant, not a privileged global tenant. Additional organizations may be onboarded later. Each tenant owns its users, projects, registers, analytics, reports, exports, settings, and audit context.

## Security invariants

1. Every tenant-owned record must carry a server-governed `tenantId`.
2. A tenant identifier supplied by a browser or API caller is never trusted as authority. The server derives the caller's tenant from the authoritative authenticated profile (or a verified, server-issued claim) and validates requested tenant/project scope.
3. Every project belongs to exactly one tenant. A project identifier is not sufficient authorization by itself.
4. Every API that accepts a project identifier, project name, dataset, analytics payload, or export request must enforce tenant membership and project scope before processing or returning data.
5. Cross-tenant access is denied by default, including administrator paths. Platform-wide administration must be an explicit, separately audited capability; tenant administrators remain tenant-scoped.
6. Create, update, import, background-job, cache, and export paths must preserve tenant boundaries. Cache keys and job identifiers must include tenant and project scope.
7. Tenant ownership and authorization fields cannot be changed by ordinary users. Provisioning and migration are privileged, audited operations.
8. Existing certified immutable files and security baselines must not be modified without the documented governance approval and regenerated evidence.

## Required implementation sequence

1. Inventory all tenant-owned collections, documents, API routes, background jobs, caches, imports, and export paths.
2. Define a canonical authorization context: `uid`, `tenantId`, roles, and authorized project IDs. Populate it only from the authoritative user profile after token verification.
3. Introduce shared server-side authorization helpers for tenant and project access. Fail closed for missing tenant/project ownership, malformed IDs, unknown projects, and mismatches.
4. Resolve project ownership from authoritative server-side records; do not authorize from caller-provided `projectName` or `tenantId` alone.
5. Update Firestore rules and any server data-access layer under the immutable-security governance process. Do not treat Firestore rules as a substitute for API authorization.
6. Add emulator and API integration tests using at least two tenants, including identical project IDs in different tenants, same-tenant allowed access, cross-tenant denied reads/writes, role boundaries, and attempted tenant/project spoofing.
7. Verify tenant separation for analytics calculations, AI insights, exports (PDF/PPTX/XLSX), caches, audit logs, and background jobs.
8. Run migration/readiness checks for existing Innovo Build records before enabling enforcement. Records without a verified tenant owner must fail closed or be quarantined; never silently assign ownership.

## Release acceptance criteria

- No tenant-scoped route processes or returns data until tenant and project authorization succeeds.
- Cross-tenant tests pass for reads, writes, updates, deletes, imports, metrics, insights, and exports.
- Platform administrator access is explicit, least-privileged, and audited; tenant administrators cannot cross tenant boundaries.
- Firestore emulator tests and real API integration tests exercise the same authorization contract.
- Existing NCR and document-control calculation baselines remain unchanged unless separately approved.
- Deployment verification confirms the exact reviewed commit and runtime configuration.

## Current known gaps (from the review of PR #2)

- Firestore project authorization currently checks role and `projectScope`, but does not compare the user's tenant with the target project's tenant.
- The server auth context currently omits `tenantId` and `projectScope`.
- The metrics calculation and AI insights endpoints accept caller-supplied datasets/payloads without server-side project/tenant scope authorization.
- Existing emulator coverage does not yet test cross-tenant access, same project IDs across tenants, or tenant spoofing.

These are release blockers for the accepted multi-tenant product direction. This ADR records the decision and acceptance criteria; it does not claim that enforcement has already been implemented.

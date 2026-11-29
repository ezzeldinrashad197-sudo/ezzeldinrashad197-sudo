# Multi-Tenant Implementation Inventory and Security Work Plan

- Status: Review baseline; implementation not yet enabled.
- Decision: ADR-001 accepted on 2026-11-29.
- Branch: fix/performance-kpi-fast-path
- Scope: server authorization, Firestore ownership, analytics, AI, exports, caches, jobs, migration and tests.

## 1. Verified current-state inventory

### Identity and authorization
- `server.ts` verifies Firebase ID tokens through Identity Toolkit and reads the authoritative `/users/{uid}` Firestore profile.
- Current attached `req.user` contains `uid`, `email`, `roles`, and `displayName`; it does not include `tenantId` or `projectScope`.
- The identity-linking route copies the pre-provisioned email profile fields into the UID profile. This can preserve a pre-provisioned `tenantId` if present, but the code does not require it or reject missing tenant ownership.
- The Firestore user-profile create flow permits a default viewer profile without `tenantId`; the pre-provisioned linking branch only copies tenantId if it exists on the source profile.
- Therefore legacy and self-created user profiles cannot yet be assumed to have a valid tenant assignment.

### Firestore authorization
- `firestore.rules` already treats `tenantId` as an immutable authorization field on profile updates.
- The current project access helper `isAdminOrProjectMember(projectId)` checks admin role or `projectScope`; it does not resolve the project document and compare project.tenantId with user.tenantId.
- Project-owned collections currently include `project_stats/{projectId}`, `projects/{projectId}`, `analytics/{analyticsId}`, and `reports/{reportId}`. The latter two derive access from the record's `projectId`.
- `audit_logs` is user-owned for reads and append-only for writes; it currently has no explicit tenant ownership condition.
- `settings` is globally admin-readable/writable under current rules; this needs classification into platform settings versus tenant settings before multi-tenant rollout.
- A global `admins/{uid}` document grants admin status in the current rules. This must be separated from tenant-admin authority; platform-wide authority must be explicit and audited.

### API route inventory verified in server.ts
| Route | Current authentication | Multi-tenant requirement |
|---|---|---|
| `POST /api/metrics/calculate` | Any authenticated role | Bind requested project/dataset to server-derived tenant and project scope; do not trust caller tenant/project labels |
| `POST /api/insights` | Any authenticated role plus IP/AI rate limits | Same authorization before processing AI payload; tenant-aware quotas and audit context |
| `GET /api/metrics` | admin/executive/pd/dc role | Clarify tenant-scoped versus platform-wide operational metrics; redact cross-tenant event data |
| `GET /api/jobs` | admin/executive/pd/dc role | Scope job lists/history by tenant and project; avoid global job visibility |
| `GET /api/security-regression-tests` | admin/executive/pd/dc role | Platform-only or tenant-scoped administrative capability must be explicit |
| `GET /api/load-stress-tests` | admin/executive/pd/dc role | Restrict to platform operations or run tenant-isolated jobs |
| `GET /api/security-self-test` | admin/executive/pd/dc role | Restrict global rule/config inspection to platform operator |
| `GET /api/export-performance-tests` | admin/executive/pd/dc role | Tenant-aware evidence and access control |
| `GET /api/verification-report` | No auth middleware visible | Classify as public static artifact or restrict; ensure it contains no tenant-sensitive data |
| `GET /healthz`, `/api/health`, `/_ah/health` | Public | Keep limited to non-sensitive service health |
| `POST /api/link-identity` | Token verified inside route | Require a pre-provisioned tenant assignment; reject ambiguous/missing tenant profile; never accept tenant choice from caller |

This list covers routes observed in the reviewed server.ts sections; a complete route search is still required before implementation sign-off.

## 2. Cross-cutting state that must be tenant-scoped
- In-memory `NodeCache` is process-global. Any cached project data or computed result must use tenant + project + authorization-relevant filters in its key; cache entries must not be shared across tenants.
- `activeJobs` and `completedJobsHistory` are process-global collections. Every job must carry immutable tenant and project scope, and list/detail/cancel actions must enforce ownership.
- Security/telemetry logs must distinguish platform events from tenant events and avoid exposing another tenant's identities or project names.
- AI request rate tracking currently keys by client IP. Add tenant/user quota dimensions without removing abuse controls.
- Export pipelines are currently client-side in `useExport.ts` and `exportEngine.ts`; ensure source datasets are already authorized and export metadata/audit records preserve tenant/project context. Do not rely on client-side filtering as authorization.
- Any future background processing, imports, scheduled jobs, object-storage paths, and downloadable artifacts must include tenant/project ownership in storage paths and access checks.

## 3. Canonical authorization contract to implement

Server-verified request context:
```ts
interface AuthorizationContext {
  uid: string;
  email: string;
  roles: string[];
  tenantId: string;
  projectScope: string[];
  isPlatformAdmin: boolean;
}
```

Contract rules:
1. Derive tenantId, roles, and projectScope only from the authoritative UID profile after verifying the Firebase token. Do not accept these fields as authority from request body, query, headers, or client state.
2. Fail closed if tenantId is missing, malformed, inactive, or not assigned by an approved provisioning process.
3. Resolve the requested project from an authoritative project record and verify both project.tenantId === context.tenantId and projectId is in context.projectScope, unless an explicitly authorized platform operator path applies.
4. Tenant admin is not platform admin. Tenant admins remain within their tenant.
5. Use one shared middleware/helper for every tenant-scoped route and data-access operation.
6. For compute endpoints accepting client-provided datasets, establish project authorization and a trusted dataset provenance contract first. A client-supplied projectId alone does not prove the submitted rows belong to that project.
7. Platform-wide actions require a separate role/capability, reason, and audit event.

## 4. Migration and onboarding safeguards
- Inventory every existing `/users/{uid}`, pre-provisioned `/users/{email}`, project document, and project-owned record before enforcement.
- Build a dry-run migration report listing missing tenant IDs, conflicting project ownership, orphan records, duplicate project IDs, and profiles with broad admin roles.
- Assign existing Innovo Build records only after owner-approved mapping. Never infer tenant ownership from a project name or email domain alone.
- Require all new pre-provisioned users to include tenantId and projectScope; identity linking must reject incomplete records.
- Backfill project.tenantId and tenantId on tenant-owned records in a controlled, idempotent migration. Verify counts and checksums before and after.
- Quarantine unresolved/orphan records; do not silently grant access.
- Keep a rollback plan and do not activate deny-by-default tenant enforcement until migration and cross-tenant tests pass.

## 5. Required test matrix (minimum)
Use two tenants A and B, with overlapping project IDs in isolated test fixtures where the data model permits, and distinct projects as well.

- A user in tenant A can read/write only A's authorized project.
- A user in tenant A is denied access to tenant B project even if projectScope is spoofed to B's ID.
- Same project ID under a different tenant cannot be used to cross-read or cross-write.
- Request body, query, or headers cannot override tenantId, roles, or projectScope.
- Tenant admin cannot read another tenant's users, projects, analytics, reports, logs, exports, jobs, or settings.
- Platform admin cross-tenant access is explicit, least-privileged, and audited.
- Missing tenantId, missing project ownership, orphan records, and unknown projects fail closed.
- Test Firestore direct reads/writes and actual Express API integration; rules-emulator tests alone do not exercise server endpoints.
- Test metrics calculation, AI insights, export generation/download, imports, caches, and job listing/detail/cancel.
- Test identity linking, self-registration/default viewer profile, disabled users, revoked users, and profile migration.

## 6. Release gates
Do not enable multi-tenant production until:
- Route and collection inventory is complete.
- Migration dry run is reviewed and approved.
- Server-derived auth context and shared authorization guard are implemented.
- Firestore rules and server API checks enforce the same tenant/project contract.
- Two-tenant emulator and API integration matrix passes.
- Cache, job, AI, export, audit, and settings isolation passes.
- Existing Innovo Build access and NCR/SDW calculation baselines remain intact.
- A developer independently reviews the changes and matches the reviewed commit to the deployed revision.

## 7. Protected-surface note
`firestore.rules` and certified calculation/security artifacts are protected by existing governance. This inventory intentionally does not modify them. Any required changes must be handled as an explicit security-baseline revision with approval, regression evidence, and rollback plan.


## 8. Additional confirmed server-side findings (2026-11-29)

The following were confirmed by reviewing the current `server.ts` implementation, not inferred from the earlier plan:

1. **Identity linking does not enforce tenant assignment.** If an authoritative UID profile already exists, `/api/link-identity` accepts it when a role is present, even if `tenantId` is absent. When linking a pre-provisioned email profile, it copies all existing fields, but it does not require `tenantId`, tenant status, or a valid project scope before creating the UID profile.
2. **Authentication context is incomplete.** `verifyAuthAndRole` attaches only `uid`, `email`, `roles`, and `displayName`; it omits tenant identity and project scope. Consequently, downstream routes currently have no server-derived tenant authorization context.
3. **Metrics endpoint trusts caller-supplied rows.** `POST /api/metrics/calculate` accepts `dataset` from the request body, filters it, and calculates metrics without resolving a project record or proving dataset ownership/provenance. Authentication alone does not establish that the submitted rows belong to the caller's project or tenant.
4. **AI insights endpoint trusts caller-supplied project labels and analytics.** `POST /api/insights` validates `projectName`, `totalRecords`, and `stats`, but does not resolve an authoritative project ID/tenant before caching or processing the analytics payload. The cache key uses `projectName` and payload hash, not a server-derived tenant/project authorization tuple.
5. **AI route verifies identity twice.** The route chain includes `verifyAuthAndRole()` before the IP-rate middleware and again after it. This causes duplicate token/profile lookups and should be simplified when the shared authorization middleware is implemented; do not remove existing rate limits.
6. **Global job endpoints are not tenant-scoped.** `GET /api/jobs` returns all in-memory active jobs and completed history to any user who passes the broad role gate. Job records shown in the inspected route include projectName but no immutable tenantId/projectId ownership.
7. **Operational metrics expose global security telemetry.** `GET /api/metrics` returns system-wide counters and the latest security log entries. It must be explicitly classified as platform-operator-only or transformed into tenant-scoped/redacted output.
8. **Verification report is unauthenticated.** `GET /api/verification-report` serves a repository Markdown report without auth middleware. Its contents must be reviewed and the endpoint explicitly classified as public-safe or protected.
9. **Health endpoints disclose queue size.** Public health routes currently return `activeQueueCount`. This is operational metadata; decide whether it is safe to expose publicly and otherwise return only minimal liveness/readiness data.
10. **Global in-memory registries need data classification.** `securityLogs`, `activeJobs`, `completedJobsHistory`, `userRequestRegistry`, and `NodeCache` are process-wide. Any tenant-associated values require tenant/project ownership, safe cache keying, and tenant-scoped access; platform-only telemetry must not be exposed to tenant admins.

### Immediate implementation sequencing correction

Do not start by adding `tenantId` to `req.user` and assuming the problem is solved. First establish:
- an authoritative tenant registry and project-to-tenant ownership source;
- a migration dry-run for existing UID/email profiles and project records;
- a trusted dataset provenance model for metrics/AI endpoints (prefer server-side project data retrieval over arbitrary client-provided rows);
- a role distinction between platform operator and tenant administrator;
- a complete route inventory including every route declaration in `server.ts`.

Only then implement the shared guard and update Firestore rules under security-baseline review. This avoids introducing an incomplete tenant check that appears secure while still allowing cross-tenant data submission or leakage.


## 9. Firestore rule and client identity-flow confirmation (2026-11-29)

Further direct inspection of `firestore.rules`, `src/firebase.ts`, and `scripts/test-firestore-rules-runtime.ts` confirms:

- The self-created default viewer profile rule explicitly requires the new profile to omit `tenantId`, `projectScope`, `authorizedProjects`, and other authorization fields. This is compatible with the legacy single-tenant onboarding assumption, but not with fail-closed multi-tenant onboarding until a controlled tenant assignment step exists.
- The pre-provisioned email-to-UID profile linking rule permits `tenantId` and `projectScope` to be absent on the source profile; if supplied on the new UID profile, they must match the email profile. The rule does not require either field to exist.
- The `isAdmin()` helper grants broad access to roles `all`, `executive`, and `admin`, or any UID present in the global `admins/{uid}` collection. This is a global authorization bypass relative to tenant isolation unless these identities are explicitly designated as platform operators and audited.
- `isAdminOrProjectMember(projectId)` does not load `projects/{projectId}` or compare its `tenantId` to the signed-in user's tenant. A user with a matching projectScope value can pass the project membership predicate without a tenant equality check.
- The Firestore runtime test's case 14 denies reading `project_stats/P-999` because it is outside the test user's projectScope. It does not establish a tenant mismatch test: the fixture uses a single tenant label (`tenant-structusight`) and has no paired tenant-B project fixture.
- `src/firebase.ts` uses Firebase Auth `currentUser.tenantId` only in diagnostic error metadata. The application authorization helper `getCurrentUserProjectScope()` reads projectScope from the Firestore profile but does not retrieve/validate a tenant registry or project ownership. Firebase Authentication tenantId, if any, must not be confused with the application's business-tenant identifier without an explicit mapping.

### Required test additions before changing the security baseline

1. Create fixture tenant A and tenant B with distinct tenant registry records.
2. Create project documents with explicit tenant ownership; include same project key in isolated fixture databases or use distinct project IDs plus a spoofed scope attempt where Firestore document IDs cannot overlap.
3. Verify tenant A user cannot read/write tenant B `projects`, `project_stats`, `analytics`, or `reports`, even if a malicious profile fixture contains the other project's ID in projectScope.
4. Verify a tenant admin is not globally privileged and a platform admin is only privileged through a separate explicit claim/profile capability.
5. Verify viewer onboarding and email linking reject missing/unknown/inactive tenant assignments once the approved provisioning workflow is in place.
6. Verify profile updates cannot alter tenant ownership and project creation binds tenantId from trusted server context rather than client input.

No protected Firestore rule or client auth code was changed. These are additional release blockers and test requirements, not a claim that tenant isolation is implemented.


## 10. Complete Express route declaration inventory (server.ts, commit 6651b76)

A full-file scan of the current branch's `server.ts` found the following route declarations. This list is based on the actual route declarations, not selected excerpts:

| Route | Required treatment |
|---|---|
| `GET /healthz`, `GET /api/health`, `GET /_ah/health` | Public minimal liveness/readiness only; remove queue counts or other tenant/operational detail unless explicitly approved |
| `GET /api/verification-report` | Public only after content review proves no sensitive data; otherwise protect with platform-operator capability |
| `POST /api/link-identity` | Verified token + approved pre-provisioned tenant assignment; fail closed on missing/inactive tenant and invalid project scope |
| `GET /api/metrics` | Platform-operator only for global counters/security telemetry, or tenant-scoped/redacted alternative |
| `POST /api/metrics/calculate` | Authorize tenant/project and trusted dataset provenance before calculation; arbitrary client-supplied rows must not be treated as project-owned |
| `GET /api/security-regression-tests` | Platform-operator capability; do not expose global security diagnostics to tenant admins |
| `GET /api/load-stress-tests` | Platform-operator capability; tenant jobs must be isolated |
| `GET /api/jobs` | Tenant/project-filtered job records; platform operator can inspect global jobs through separately audited path |
| `GET /api/security-self-test` | Platform-operator capability; avoid leaking global rules/configuration |
| `GET /api/export-performance-tests` | Platform-operator capability or tenant-scoped test evidence |
| `POST /api/insights` | Authorize tenant/project and data provenance before AI processing; tenant-aware cache and quota keys |
| `GET *all` | Front-end SPA fallback, not an API authorization route |

The route inventory is complete for the current `server.ts` snapshot. Re-run this inventory whenever route declarations move to separate routers or new API modules are added.

### Implementation dependency order
1. **Provisioning contract:** define tenant registry, active/inactive status, project ownership and approved initial Innovo Build mapping.
2. **Read-only migration audit:** count all UID/email user profiles, projects, project_stats, analytics, reports, audit logs, settings and job/cache records; report missing, orphaned, conflicting, and duplicate ownership without changing data.
3. **Auth context:** after Firebase token verification, load authoritative UID profile and tenant registry; attach immutable `tenantId`, `projectScope`, tenant role and explicit `isPlatformAdmin` capability to server request context. Never read these authorities from request payload.
4. **Shared project resolver:** resolve the authoritative project document, require its tenantId to equal the caller tenant, and check project scope. Tenant administrators remain tenant-scoped.
5. **Route-by-route enforcement:** implement the treatment in this route table, including metrics/AI provenance, job scoping, telemetry, report access and health minimization.
6. **Firestore baseline revision:** only after the migration plan and test matrix are approved, update rules and emulator fixtures to enforce tenant equality on every project-owned collection and split tenant-admin from platform-admin access.
7. **End-to-end evidence:** run two-tenant Firestore emulator and Express API integration tests, plus export/cache/job/AI isolation tests, then re-run existing regression gates and verify Innovo Build baselines.

### Current verification status
- Route declaration inventory: complete for the inspected `server.ts` snapshot.
- Tenant registry/schema: not implemented.
- Existing-record migration audit: not implemented; no data has been changed.
- Shared tenant authorization middleware: not implemented.
- Two-tenant Firestore/API integration tests: not implemented.
- Production enforcement: not enabled.

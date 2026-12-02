# Two-Tenant Isolation Prototype — Review Boundary

- Status: Experimental emulator-only security prototype; NOT production rules.
- Production rules: `firestore.rules` remains unchanged.
- Prototype rules: `firestore.tenant-prototype.rules`.
- Runtime tests: `scripts/test-tenant-isolation-prototype.ts`.
- CI command: `npm run test:tenant-isolation-prototype` under a separate Firestore Emulator invocation.

## What this prototype exercises

The separate ruleset models:
- Active tenant registry records.
- Immutable tenant ownership on project data.
- Tenant membership and tenant-admin scope.
- Project ownership lookup before access to project statistics.
- Explicit tenant/project equality for analytics and reports.
- Tenant-bound, append-only audit logs.
- Denial of unclassified legacy global settings.
- A narrowly named `platform_admin` role rather than treating legacy `admin`, `executive`, or `all` as platform-wide authority.

The emulator fixture includes tenant A and tenant B. Tenant A's ordinary user is deliberately given a poisoned project scope containing tenant B's project ID; tenant equality must still deny access.

## Explicit limitations

This is a policy-model experiment, not a drop-in replacement for the current rules:
- It does not provision tenants or migrate existing user/project records.
- It does not prove the current production dataset has tenantId fields or valid ownership.
- It does not address every collection, nested collection, Storage object, import, export, cache, AI insight, or background job.
- It does not implement or test Express API authorization middleware.
- It does not resolve legacy role mapping, platform-admin MFA, tenant invitation flows, or settings classification.
- The prototype's create/update permissions are intentionally narrow and need developer/security review against actual client write patterns before any adoption.
- Emulator success is not evidence of deployed Cloud Run or live Firestore behavior.

## Adoption gate

Do not copy this ruleset over `firestore.rules`. Before any production adoption:
1. Run and review the read-only migration audit against the explicitly approved Firestore project/database.
2. Reconcile all missing, orphaned, duplicate, and conflicting ownership records.
3. Confirm collection schemas and every client/server read/write path.
4. Build and pass two-tenant Express API integration tests, including metrics dataset provenance, AI payloads, exports, caches, jobs, and identity linking.
5. Obtain independent security review and approve a rollback plan.
6. Verify the exact deployed Cloud Run revision and Firestore ruleset after separately authorized deployment.

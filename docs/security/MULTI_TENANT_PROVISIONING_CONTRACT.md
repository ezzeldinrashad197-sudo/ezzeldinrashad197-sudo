# Multi-Tenant Provisioning Contract

- Status: Proposed contract for developer review; not yet implemented.
- Parent decision: ADR-001-multi-tenant-isolation.md
- Date: 2026-11-29

## 1. Canonical tenant record

Collection: `tenants/{tenantId}`

Required fields:
- `tenantId`: immutable identifier matching the document ID.
- `name`: organization display name.
- `status`: `active` | `suspended` | `pending`.
- `createdAt`, `updatedAt`: server timestamps.
- `provisionedBy`: trusted platform operator UID.
- `schemaVersion`: integer for controlled migrations.

Optional governance fields:
- `externalOrganizationRef`: approved external reference; not an authorization source.
- `settingsRef`: pointer to tenant-scoped settings.
- `suspendedAt`, `suspensionReason`.

Tenant IDs must be generated/approved by the provisioning service. They must not be selected by a public registration request.

## 2. Project ownership

Every `projects/{projectId}` record must contain:
- `projectId`: immutable identifier matching the document ID.
- `tenantId`: immutable owner, assigned by trusted provisioning/server code.
- `status`: `active` | `archived`.
- `createdAt`, `updatedAt`.

Project ownership must not be inferred from project name, email domain, or a caller-supplied tenant ID. A project cannot be moved between tenants through an ordinary update. A transfer, if ever supported, is a privileged audited migration.

Existing project documents without tenant ownership must be listed in a dry-run report and mapped only after owner approval.

## 3. User profile authorization fields

Authoritative `users/{uid}` profile:
- `uid`: immutable authenticated UID.
- `tenantId`: required for all tenant users.
- `roles`: tenant-scoped role list.
- `projectScope`: explicit project IDs assigned within that tenant.
- `status`: `active` | `disabled` | `revoked`.
- `createdAt`, `updatedAt`.

Tenant roles:
- `tenant_admin`: administers users and projects only inside their tenant.
- `project_lead`: administers assigned projects only.
- `document_controller`: document-control operations within assigned projects.
- `analyst`: permitted analytics within assigned projects.
- `viewer`: read-only access within assigned projects.

Platform role:
- `platform_admin` is a separate explicit capability, not an alias for `admin`, `executive`, or `all`.
- Platform access requires MFA/strong authentication policy, least privilege, reason capture for cross-tenant access, and immutable audit logging.
- A tenant administrator must never acquire platform privileges from a tenant role.

Legacy roles must be mapped by an approved migration table; do not silently reinterpret broad legacy roles.

## 4. Tenant-owned data

Every tenant-owned document must either:
1. carry immutable `tenantId` and `projectId`; or
2. be nested under an authoritative tenant/project path where both ownership values can be resolved and checked.

At minimum classify:
- projects
- project_stats
- analytics
- reports
- audit_logs
- settings
- imports and source registers
- export artifacts
- background jobs
- AI insight/cache entries
- user/project invitations

A document with missing or conflicting ownership must fail closed and be quarantined during migration.

## 5. Request authorization contract

For each tenant-scoped request:
1. Verify Firebase ID token.
2. Load active UID profile from trusted server-side storage.
3. Load and verify active tenant record.
4. Resolve the requested project from the authoritative project collection.
5. Require project.tenantId === user.tenantId.
6. Require projectId in user.projectScope unless an explicitly documented tenant-admin capability grants project-wide access within that same tenant.
7. Only then read/process project data or return derived results.

Never accept `tenantId`, `roles`, `projectScope`, or project ownership from request body/query/header as authorization facts.

For endpoints that accept data rows, authorization to a project does not prove arbitrary submitted rows belong to that project. Prefer server-side dataset retrieval by project ID. If client upload is required, use a signed ingestion session and immutable upload provenance.

## 6. Innovo Build initial onboarding

Innovo Build is intended to be the first tenant. The actual tenant ID and exact project/user mapping remain unassigned until an authorized owner approves the mapping.

Required dry-run output:
- all user profiles keyed by UID and legacy email document
- legacy role and proposed tenant role
- all project records and proposed owner tenant
- projectScope values and whether each project exists
- project_stats / analytics / reports counts by project
- audit log ownership gaps
- settings requiring platform-vs-tenant classification
- orphan, duplicate, conflicting, or missing references
- exact record counts and stable checksums before migration

No production record may be modified by the dry run. The actual mapping must be reviewed and approved before a separate idempotent migration is run.

## 7. Acceptance tests

- Missing tenant record or inactive tenant: deny.
- Missing tenantId on tenant user: deny.
- Project with missing tenantId: deny.
- User tenant A + project tenant B: deny.
- Tenant A admin + tenant B project: deny.
- Tenant A user + same project ID but different tenant: deny in the supported data model.
- Spoofed tenantId/projectScope/roles in request body, query, or headers: ignored and denied.
- Platform admin cross-tenant access: only explicit capability, audited.
- Existing Innovo Build users/projects: allowed only after approved migration and exact scope mapping.
- All denies must avoid revealing whether another tenant's project or user exists.

## 8. Implementation boundary

This document is a proposed provisioning and authorization contract only. It does not create tenant records, modify Firestore rules, migrate users, or enable tenant enforcement. Implementation requires independent developer review, security-baseline governance approval, migration dry run, rollback plan, emulator/API integration tests, and production revision verification.

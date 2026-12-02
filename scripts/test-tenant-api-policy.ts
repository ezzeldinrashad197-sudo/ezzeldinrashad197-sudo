import {
  authorizeTenantProject,
  type TenantAuthorizationRepository,
  type TenantAuthProfile,
  type TenantRecord,
  type TenantProjectRecord,
} from "../src/server/tenantAuthorization";

const users = new Map<string, TenantAuthProfile>([
  ["member-A", { uid: "member-A", tenantId: "tenant-A", roles: ["document_controller"], projectScope: ["A-101", "B-202"], status: "active" }],
  ["admin-A", { uid: "admin-A", tenantId: "tenant-A", roles: ["tenant_admin"], projectScope: [], status: "active" }],
  ["admin-B", { uid: "admin-B", tenantId: "tenant-B", roles: ["tenant_admin"], projectScope: [], status: "active" }],
  ["no-tenant", { uid: "no-tenant", roles: ["viewer"], projectScope: ["A-101"], status: "active" }],
  ["orphan-tenant", { uid: "orphan-tenant", tenantId: "missing-tenant", roles: ["viewer"], projectScope: ["A-101"], status: "active" }],
  ["suspended-tenant-user", { uid: "suspended-tenant-user", tenantId: "tenant-suspended", roles: ["tenant_admin"], projectScope: [], status: "active" }],
  ["unscoped-member", { uid: "unscoped-member", tenantId: "tenant-A", roles: ["viewer"], projectScope: [], status: "active" }],
  ["disabled", { uid: "disabled", tenantId: "tenant-A", roles: ["tenant_admin"], projectScope: [], status: "disabled" }],
  ["platform", { uid: "platform", tenantId: "tenant-A", roles: ["platform_admin"], projectScope: [], status: "active" }],
]);
const tenants = new Map<string, TenantRecord>([
  ["tenant-A", { tenantId: "tenant-A", status: "active" }],
  ["tenant-B", { tenantId: "tenant-B", status: "active" }],
  ["tenant-suspended", { tenantId: "tenant-suspended", status: "suspended" }],
]);
const projects = new Map<string, TenantProjectRecord>([
  ["A-101", { projectId: "A-101", tenantId: "tenant-A", status: "active" }],
  ["B-202", { projectId: "B-202", tenantId: "tenant-B", status: "active" }],
  ["A-archived", { projectId: "A-archived", tenantId: "tenant-A", status: "archived" }],
]);
const repository: TenantAuthorizationRepository = {
  async getUser(uid) { return users.get(uid) || null; },
  async getTenant(tenantId) { return tenants.get(tenantId) || null; },
  async getProject(projectId) { return projects.get(projectId) || null; },
};
const cases: Array<{ name: string; uid?: string | null; projectId?: string | null; expected: string }> = [
  { name: "active member reaches assigned project", uid: "member-A", projectId: "A-101", expected: "ALLOW" },
  { name: "tenant admin reaches project inside own tenant", uid: "admin-A", projectId: "A-101", expected: "ALLOW" },
  { name: "tenant B admin reaches tenant B project", uid: "admin-B", projectId: "B-202", expected: "ALLOW" },
  { name: "missing UID denied", projectId: "A-101", expected: "AUTH_REQUIRED" },
  { name: "missing profile denied", uid: "unknown", projectId: "A-101", expected: "PROFILE_NOT_FOUND" },
  { name: "disabled profile denied", uid: "disabled", projectId: "A-101", expected: "PROFILE_INACTIVE" },
  { name: "missing tenant assignment denied", uid: "no-tenant", projectId: "A-101", expected: "TENANT_ASSIGNMENT_MISSING" },
  { name: "missing tenant record denied", uid: "orphan-tenant", projectId: "A-101", expected: "TENANT_NOT_FOUND" },
  { name: "suspended tenant denied", uid: "suspended-tenant-user", projectId: "A-101", expected: "TENANT_INACTIVE" },
  { name: "member without project scope denied", uid: "unscoped-member", projectId: "A-101", expected: "PROJECT_SCOPE_DENIED" },
  { name: "tenant A member cannot reach B project despite poisoned scope", uid: "member-A", projectId: "B-202", expected: "TENANT_PROJECT_MISMATCH" },
  { name: "tenant A admin cannot reach B project", uid: "admin-A", projectId: "B-202", expected: "TENANT_PROJECT_MISMATCH" },
  { name: "archived project denied", uid: "member-A", projectId: "A-archived", expected: "PROJECT_INACTIVE" },
  { name: "unknown project denied", uid: "member-A", projectId: "missing", expected: "PROJECT_NOT_FOUND" },
  { name: "platform role requires separate audited path", uid: "platform", projectId: "A-101", expected: "PLATFORM_ROLE_REQUIRES_SEPARATE_AUDIT" },
];
let failures = 0;
for (const testCase of cases) {
  const result = await authorizeTenantProject(testCase.uid, testCase.projectId, repository);
  const actual = result.allowed === true ? "ALLOW" : result.reason;
  if (actual !== testCase.expected) {
    failures++;
    console.error(`[FAIL] ${testCase.name}: expected ${testCase.expected}, got ${actual}`);
  } else console.log(`[PASS] ${testCase.name}`);
}
console.log(`Tenant API policy unit prototype: ${cases.length - failures} passed, ${failures} failed.`);
if (failures) process.exitCode = 1;

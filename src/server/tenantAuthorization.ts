export type TenantRole =
  | "tenant_admin"
  | "project_lead"
  | "document_controller"
  | "analyst"
  | "viewer"
  | "platform_admin";

export interface TenantAuthProfile {
  uid: string;
  tenantId?: string;
  roles: string[];
  projectScope: string[];
  status: "active" | "disabled" | "revoked";
}

export interface TenantRecord {
  tenantId: string;
  status: "active" | "suspended" | "pending";
}

export interface TenantProjectRecord {
  projectId: string;
  tenantId: string;
  status: "active" | "archived";
}

export interface TenantAuthorizationRepository {
  getUser(uid: string): Promise<TenantAuthProfile | null>;
  getTenant(tenantId: string): Promise<TenantRecord | null>;
  getProject(projectId: string): Promise<TenantProjectRecord | null>;
}

export type TenantAuthorizationResult =
  | {
      allowed: true;
      context: {
        uid: string;
        tenantId: string;
        projectId: string;
        roles: string[];
      };
    }
  | {
      allowed: false;
      reason:
        | "AUTH_REQUIRED"
        | "PROFILE_NOT_FOUND"
        | "PROFILE_INACTIVE"
        | "TENANT_ASSIGNMENT_MISSING"
        | "TENANT_NOT_FOUND"
        | "TENANT_INACTIVE"
        | "PROJECT_NOT_FOUND"
        | "PROJECT_INACTIVE"
        | "TENANT_PROJECT_MISMATCH"
        | "PROJECT_SCOPE_DENIED"
        | "PLATFORM_ROLE_REQUIRES_SEPARATE_AUDIT";
    };

/**
 * Pure fail-closed policy decision. All identity and ownership records must
 * come from a trusted server-side repository, never from request payloads.
 * This module is a policy prototype until wired into Express routes.
 */
export async function authorizeTenantProject(
  uid: string | null | undefined,
  projectId: string | null | undefined,
  repository: TenantAuthorizationRepository,
): Promise<TenantAuthorizationResult> {
  if (!uid || !projectId) return { allowed: false, reason: "AUTH_REQUIRED" };

  const user = await repository.getUser(uid);
  if (!user || user.uid !== uid) return { allowed: false, reason: "PROFILE_NOT_FOUND" };
  if (user.status !== "active") return { allowed: false, reason: "PROFILE_INACTIVE" };
  if (!user.tenantId) return { allowed: false, reason: "TENANT_ASSIGNMENT_MISSING" };

  const tenant = await repository.getTenant(user.tenantId);
  if (!tenant || tenant.tenantId !== user.tenantId) {
    return { allowed: false, reason: "TENANT_NOT_FOUND" };
  }
  if (tenant.status !== "active") return { allowed: false, reason: "TENANT_INACTIVE" };

  const project = await repository.getProject(projectId);
  if (!project || project.projectId !== projectId) {
    return { allowed: false, reason: "PROJECT_NOT_FOUND" };
  }
  if (project.status !== "active") return { allowed: false, reason: "PROJECT_INACTIVE" };
  if (project.tenantId !== user.tenantId) {
    return { allowed: false, reason: "TENANT_PROJECT_MISMATCH" };
  }

  const roles = user.roles.map((role) => role.trim().toLowerCase()).filter(Boolean);
  if (roles.includes("platform_admin")) {
    return { allowed: false, reason: "PLATFORM_ROLE_REQUIRES_SEPARATE_AUDIT" };
  }
  const tenantAdmin = roles.includes("tenant_admin");
  if (!tenantAdmin && !user.projectScope.includes(projectId)) {
    return { allowed: false, reason: "PROJECT_SCOPE_DENIED" };
  }

  return {
    allowed: true,
    context: { uid, tenantId: tenant.tenantId, projectId, roles },
  };
}

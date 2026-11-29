/**
 * Read-only multi-tenant migration inventory.
 *
 * SAFETY:
 * - Firebase Admin ADC; explicit project/database confirmation is mandatory.
 * - Bounded, paginated reads only. No writes, updates, deletes, or migrations.
 * - Emits aggregate counts only; no user names, emails, document IDs, or raw records.
 * - Requires read-only IAM permissions for the selected Firestore database.
 *
 * Run:
 * FIREBASE_PROJECT_ID=<approved-project> FIRESTORE_DATABASE_ID=<approved-database> \
 *   npm run audit:tenant-migration -- --confirm-project-id=<approved-project> \
 *   --confirm-database-id=<approved-database>
 */
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { FieldPath, getFirestore, type DocumentData, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import firebaseConfig from "../firebase-applet-config.json";

type CollectionSummary = {
  documents: number;
  missingTenantId: number;
  tenantIdPresent: number;
  missingProjectId: number;
  resolvableFromProject: number;
  unresolvedOwnership: number;
  tenantProjectMismatch: number;
};

const PAGE_SIZE = 400;
const normalized = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

function requiredConfirmation(flag: string): string {
  return process.argv.find((arg) => arg.startsWith(`--${flag}=`))
    ?.slice(flag.length + 3).trim() || "";
}

function requireExplicitTarget(): { projectId: string; databaseId: string } {
  const projectId = normalized(process.env.FIREBASE_PROJECT_ID);
  const confirmedProject = requiredConfirmation("confirm-project-id");
  const configuredProject = normalized((firebaseConfig as { projectId?: string }).projectId);
  const databaseId = normalized(process.env.FIRESTORE_DATABASE_ID) ||
    normalized((firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId) ||
    "(default)";
  const confirmedDatabase = requiredConfirmation("confirm-database-id");
  const configuredDatabase = normalized((firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId) || "(default)";

  if (!projectId || !confirmedProject || !confirmedDatabase) {
    throw new Error("Audit not started. Explicitly set FIREBASE_PROJECT_ID and pass matching --confirm-project-id and --confirm-database-id values.");
  }
  if (projectId !== confirmedProject) {
    throw new Error("Project confirmation does not match FIREBASE_PROJECT_ID.");
  }
  if (databaseId !== confirmedDatabase) {
    throw new Error("Database confirmation does not match FIRESTORE_DATABASE_ID / repository configuration.");
  }
  if (configuredProject && projectId !== configuredProject) {
    throw new Error("Selected project differs from the repository Firebase project. Resolve environment mapping before auditing.");
  }
  if (configuredDatabase !== "(default)" && databaseId !== configuredDatabase) {
    throw new Error("Selected database differs from the repository Firebase database configuration.");
  }
  return { projectId, databaseId };
}

const target = requireExplicitTarget();
const app = initializeApp({
  credential: applicationDefault(),
  projectId: target.projectId,
}, "structusight-multitenant-readonly-audit");
const db = getFirestore(app, target.databaseId);

async function scanCollection(
  collectionName: string,
  visit: (snapshot: QueryDocumentSnapshot<DocumentData>) => void,
): Promise<number> {
  const collection = db.collection(collectionName);
  let cursor: QueryDocumentSnapshot<DocumentData> | undefined;
  let count = 0;

  while (true) {
    let query = collection.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) break;

    for (const snapshot of page.docs) {
      visit(snapshot);
      count++;
    }
    cursor = page.docs[page.docs.length - 1];
    if (page.size < PAGE_SIZE) break;
  }
  return count;
}

async function main() {
  // Keep only the minimum ownership indexes needed to reconcile later collections.
  const userTenantById = new Map<string, string>();
  const userRoleCounts: Record<string, number> = {};
  const userTenantIds = new Set<string>();
  let profilesMissingTenant = 0;
  let legacyEmailProfiles = 0;

  const totalProfiles = await scanCollection("users", (snapshot) => {
    const data = snapshot.data();
    const tenantId = normalized(data.tenantId);
    const uid = normalized(data.uid);
    const linkedUid = normalized(data.linkedToUid);
    const role = normalized(data.role) ||
      (Array.isArray(data.roles) ? data.roles.map(String).sort().join(",") : "unassigned");
    userRoleCounts[role] = (userRoleCounts[role] || 0) + 1;
    if (!tenantId) profilesMissingTenant++;
    else {
      userTenantIds.add(tenantId);
      userTenantById.set(snapshot.id, tenantId);
      if (uid) userTenantById.set(uid, tenantId);
      if (linkedUid) userTenantById.set(linkedUid, tenantId);
    }
    if (snapshot.id.includes("@")) legacyEmailProfiles++;
  });

  const projectTenantById = new Map<string, string>();
  const projectTenantIds = new Set<string>();
  let projectsMissingTenant = 0;
  const totalProjects = await scanCollection("projects", (snapshot) => {
    const tenantId = normalized(snapshot.get("tenantId"));
    if (!tenantId) projectsMissingTenant++;
    else {
      projectTenantIds.add(tenantId);
      projectTenantById.set(snapshot.id, tenantId);
    }
  });

  const resourceSummary: Record<string, CollectionSummary> = {};
  for (const collectionName of ["project_stats", "analytics", "reports", "audit_logs"]) {
    const summary: CollectionSummary = {
      documents: 0,
      missingTenantId: 0,
      tenantIdPresent: 0,
      missingProjectId: 0,
      resolvableFromProject: 0,
      unresolvedOwnership: 0,
      tenantProjectMismatch: 0,
    };

    summary.documents = await scanCollection(collectionName, (snapshot) => {
      const data = snapshot.data();
      const directTenant = normalized(data.tenantId);
      // Firestore rules define /project_stats/{projectId}; for this collection
      // the document ID is the canonical project key when projectId is absent.
      // Other collections must carry an explicit projectId field.
      const projectIdValue = normalized(data.projectId) ||
        (collectionName === "project_stats" ? snapshot.id : "");
      const projectTenant = projectIdValue ? projectTenantById.get(projectIdValue) || "" : "";
      const userTenant = collectionName === "audit_logs"
        ? userTenantById.get(normalized(data.userId)) || ""
        : "";

      if (directTenant) summary.tenantIdPresent++;
      else summary.missingTenantId++;
      if (!projectIdValue) summary.missingProjectId++;
      if (!directTenant && projectTenant) summary.resolvableFromProject++;
      if (!directTenant && !projectTenant && !userTenant) summary.unresolvedOwnership++;
      if (directTenant && projectTenant && directTenant !== projectTenant) {
        summary.tenantProjectMismatch++;
      }
    });
    resourceSummary[collectionName] = summary;
  }

  const settingsSummary = {
    totalDocuments: 0,
    tenantScopedDocuments: 0,
    globalOrUnclassifiedDocuments: 0,
  };
  settingsSummary.totalDocuments = await scanCollection("settings", (snapshot) => {
    if (normalized(snapshot.get("tenantId"))) settingsSummary.tenantScopedDocuments++;
    else settingsSummary.globalOrUnclassifiedDocuments++;
  });

  const output = {
    auditType: "READ_ONLY_MULTI_TENANT_MIGRATION_INVENTORY",
    generatedAt: new Date().toISOString(),
    projectId: target.projectId,
    databaseId: target.databaseId,
    readOnly: true,
    writesPerformed: 0,
    pageSize: PAGE_SIZE,
    note: "Aggregate counts only. No ownership is inferred as an approved migration mapping. Only listed top-level collections are scanned.",
    users: {
      totalProfiles,
      profilesMissingTenantId: profilesMissingTenant,
      legacyEmailProfiles,
      roleCounts: userRoleCounts,
    },
    projects: {
      totalProjectDocuments: totalProjects,
      projectsWithTenantId: totalProjects - projectsMissingTenant,
      projectsMissingTenantId: projectsMissingTenant,
    },
    tenantDistribution: {
      distinctTenantIdsOnUserProfiles: userTenantIds.size,
      distinctTenantIdsOnProjectRecords: projectTenantIds.size,
    },
    resourceOwnership: resourceSummary,
    settingsClassification: {
      ...settingsSummary,
      note: "Settings may be platform-global or tenant-scoped; untagged settings require classification, not automatic tenant assignment.",
    },
    excludedFromThisReadOnlyPass: [
      "Cloud Storage objects and export artifacts",
      "in-memory process cache and active/completed jobs",
      "subcollections below the listed top-level collections",
      "external source workbooks not stored in Firestore",
      "Cloud Run runtime secrets and deployed revision",
    ],
  };

  process.stdout.write(JSON.stringify(output, null, 2) + "\n");
}

main().catch((error) => {
  process.stderr.write(`READ_ONLY_AUDIT_ABORTED: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});

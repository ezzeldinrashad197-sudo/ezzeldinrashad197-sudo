/**
 * Read-only multi-tenant migration inventory.
 *
 * SAFETY:
 * - Uses Firebase Admin Application Default Credentials (ADC).
 * - Reads only the explicitly listed top-level collections.
 * - Never writes, updates, deletes, or migrates documents.
 * - Emits aggregate counts only; no emails, names, document IDs, or record contents.
 * - Requires an explicit project-id confirmation to reduce wrong-project execution.
 *
 * Run:
 *   FIREBASE_PROJECT_ID=<approved-project> npx tsx scripts/audit-multitenant-migration.ts --confirm-project-id=<approved-project>
 *
 * The executing identity must have read-only IAM access to the selected Firestore database.
 */
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { FieldPath, getFirestore } from "firebase-admin/firestore";
import firebaseConfig from "../firebase-applet-config.json";

type DocData = Record<string, any>;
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
const TARGET_COLLECTIONS = [
  "users",
  "projects",
  "project_stats",
  "analytics",
  "reports",
  "audit_logs",
  "settings",
] as const;

const normalized = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

function requireExplicitProjectConfirmation(): string {
  const configuredProject = normalized(process.env.FIREBASE_PROJECT_ID);
  const confirmation = process.argv.find((arg) => arg.startsWith("--confirm-project-id="))
    ?.slice("--confirm-project-id=".length).trim();
  const expectedProject = normalized((firebaseConfig as any).projectId);

  if (!configuredProject || !confirmation) {
    throw new Error(
      "Read-only audit not started. Set FIREBASE_PROJECT_ID and pass --confirm-project-id=<same-project-id> after confirming the intended environment."
    );
  }
  if (configuredProject !== confirmation) {
    throw new Error("Project confirmation does not match FIREBASE_PROJECT_ID.");
  }
  if (expectedProject && configuredProject !== expectedProject) {
    throw new Error(
      "Configured project does not match this repository's Firebase project configuration. Stop and resolve the environment mapping before auditing."
    );
  }
  return configuredProject;
}

async function readCollection(collectionName: string) {
  const db = getFirestore(app, databaseId);
  const collection = db.collection(collectionName);
  const documents: Array<{ id: string; data: DocData }> = [];
  let cursor: any;

  while (true) {
    let query = collection.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) break;

    for (const snapshot of page.docs) {
      documents.push({ id: snapshot.id, data: snapshot.data() as DocData });
    }
    cursor = page.docs[page.docs.length - 1];
    if (page.size < PAGE_SIZE) break;
  }
  return documents;
}

const projectId = requireExplicitProjectConfirmation();
const databaseId = normalized((firebaseConfig as any).firestoreDatabaseId) || "(default)";
const app = initializeApp({
  credential: applicationDefault(),
  projectId,
}, "structusight-multitenant-readonly-audit");

async function main() {
  const loaded = await Promise.all(TARGET_COLLECTIONS.map(async (name) => [
    name,
    await readCollection(name),
  ] as const));
  const collections = Object.fromEntries(loaded) as Record<string, Array<{id:string;data:DocData}>>;

  const userTenantById = new Map<string, string>();
  const userRoleCounts: Record<string, number> = {};
  let profilesMissingTenant = 0;
  let legacyEmailProfiles = 0;

  for (const doc of collections.users || []) {
    const data = doc.data;
    const tenantId = normalized(data.tenantId);
    const uid = normalized(data.uid);
    const linkedUid = normalized(data.linkedToUid);
    const role = normalized(data.role) || (Array.isArray(data.roles) ? data.roles.map(String).join(",") : "unassigned");
    userRoleCounts[role] = (userRoleCounts[role] || 0) + 1;
    if (!tenantId) profilesMissingTenant++;
    if (doc.id.includes("@")) legacyEmailProfiles++;
    if (tenantId) {
      userTenantById.set(doc.id, tenantId);
      if (uid) userTenantById.set(uid, tenantId);
      if (linkedUid) userTenantById.set(linkedUid, tenantId);
    }
  }

  const projectTenantById = new Map<string, string>();
  let projectsMissingTenant = 0;
  for (const doc of collections.projects || []) {
    const tenantId = normalized(doc.data.tenantId);
    if (!tenantId) projectsMissingTenant++;
    else projectTenantById.set(doc.id, tenantId);
  }

  const resourceNames = ["project_stats", "analytics", "reports", "audit_logs"];
  const resourceSummary: Record<string, CollectionSummary> = {};

  for (const name of resourceNames) {
    const docs = collections[name] || [];
    const summary: CollectionSummary = {
      documents: docs.length,
      missingTenantId: 0,
      tenantIdPresent: 0,
      missingProjectId: 0,
      resolvableFromProject: 0,
      unresolvedOwnership: 0,
      tenantProjectMismatch: 0,
    };

    for (const doc of docs) {
      const data = doc.data;
      const directTenant = normalized(data.tenantId);
      const projectIdValue = normalized(data.projectId) || (name === "project_stats" ? doc.id : "");
      const projectTenant = projectIdValue ? projectTenantById.get(projectIdValue) || "" : "";
      const userTenant = name === "audit_logs" ? userTenantById.get(normalized(data.userId)) || "" : "";

      if (directTenant) summary.tenantIdPresent++;
      else summary.missingTenantId++;

      if (!projectIdValue) summary.missingProjectId++;
      if (!directTenant && projectTenant) summary.resolvableFromProject++;

      const derivedTenant = projectTenant || userTenant;
      if (!directTenant && !derivedTenant) summary.unresolvedOwnership++;
      if (directTenant && projectTenant && directTenant !== projectTenant) {
        summary.tenantProjectMismatch++;
      }
    }
    resourceSummary[name] = summary;
  }

  const projectScope = {
    totalProjectDocuments: (collections.projects || []).length,
    projectsWithTenantId: (collections.projects || []).length - projectsMissingTenant,
    projectsMissingTenantId: projectsMissingTenant,
  };

  const output = {
    auditType: "READ_ONLY_MULTI_TENANT_MIGRATION_INVENTORY",
    generatedAt: new Date().toISOString(),
    projectId,
    databaseId,
    readOnly: true,
    writesPerformed: 0,
    note: "Aggregate counts only. Missing ownership is not auto-assigned. Counts cover the listed top-level collections only.",
    users: {
      totalProfiles: (collections.users || []).length,
      profilesMissingTenantId: profilesMissingTenant,
      legacyEmailProfiles,
      roleCounts: userRoleCounts,
    },
    projects: projectScope,
    tenantDistribution: {
      distinctTenantIdsOnUserProfiles: new Set(
        (collections.users || []).map((d) => normalized(d.data.tenantId)).filter(Boolean)
      ).size,
      distinctTenantIdsOnProjectRecords: new Set(
        (collections.projects || []).map((d) => normalized(d.data.tenantId)).filter(Boolean)
      ).size,
    },
    resourceOwnership: resourceSummary,
    settingsClassification: {
      totalDocuments: (collections.settings || []).length,
      tenantScopedDocuments: (collections.settings || []).filter((d) => Boolean(normalized(d.data.tenantId))).length,
      globalOrUnclassifiedDocuments: (collections.settings || []).filter((d) => !normalized(d.data.tenantId)).length,
      note: "Current rules treat settings as globally admin-managed; missing tenantId is a classification item, not automatically an ownership defect.",
    },
    excludedFromThisReadOnlyPass: [
      "Cloud Storage objects and export artifacts",
      "in-memory process cache and active/completed jobs",
      "subcollections below the listed top-level collections",
      "external source workbooks not stored in Firestore",
      "Cloud Run runtime secrets and deployment revision",
    ],
  };

  process.stdout.write(JSON.stringify(output, null, 2) + "\n");
}

main().catch((error) => {
  process.stderr.write(`READ_ONLY_AUDIT_ABORTED: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});

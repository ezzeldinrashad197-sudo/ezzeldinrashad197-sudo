import { initializeTestEnvironment, type RulesTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";
import * as fs from "node:fs";
import * as path from "node:path";

const PROJECT_ID = "structusight-tenant-prototype";
const RULES_PATH = path.resolve(process.cwd(), "firestore.tenant-prototype.rules");
let env: RulesTestEnvironment | undefined;

async function run() {
  let passed = 0;
  let failed = 0;
  const check = async (name: string, action: Promise<unknown>, allow: boolean) => {
    try {
      if (allow) await assertSucceeds(action);
      else await assertFails(action);
      passed++;
      console.log(`[PASS] ${name}`);
    } catch (error) {
      failed++;
      console.error(`[FAIL] ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  try {
    env = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules: fs.readFileSync(RULES_PATH, "utf8"),
        host: process.env.FIRESTORE_EMULATOR_HOST?.split(":")[0] || "127.0.0.1",
        port: Number(process.env.FIRESTORE_EMULATOR_HOST?.split(":")[1] || 8080),
      },
    });

    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await Promise.all([
        doc(db, "tenants/tenant-A"), doc(db, "tenants/tenant-B"),
      ].map((ref, i) => setDoc(ref, { tenantId: i ? "tenant-B" : "tenant-A", status: "active" })));
      await setDoc(doc(db, "users/user-A"), {
        tenantId: "tenant-A", role: "document_controller",
        // Deliberately poisoned scope: B's project must still be denied.
        projectScope: ["A-101", "B-202"],
      });
      await setDoc(doc(db, "users/admin-A"), {
        tenantId: "tenant-A", role: "tenant_admin", projectScope: [],
      });
      await setDoc(doc(db, "users/admin-B"), {
        tenantId: "tenant-B", role: "tenant_admin", projectScope: [],
      });
      await setDoc(doc(db, "projects/A-101"), {
        projectId: "A-101", tenantId: "tenant-A", status: "active",
      });
      await setDoc(doc(db, "projects/B-202"), {
        projectId: "B-202", tenantId: "tenant-B", status: "active",
      });
      await setDoc(doc(db, "project_stats/A-101"), {
        projectId: "A-101", tenantId: "tenant-A", metric: 10,
      });
      await setDoc(doc(db, "project_stats/B-202"), {
        projectId: "B-202", tenantId: "tenant-B", metric: 20,
      });
      await setDoc(doc(db, "analytics/ana-A"), {
        projectId: "A-101", tenantId: "tenant-A", score: 90,
      });
      await setDoc(doc(db, "analytics/ana-B"), {
        projectId: "B-202", tenantId: "tenant-B", score: 80,
      });
      await setDoc(doc(db, "reports/report-A"), {
        projectId: "A-101", tenantId: "tenant-A", title: "A report",
      });
      await setDoc(doc(db, "reports/report-B"), {
        projectId: "B-202", tenantId: "tenant-B", title: "B report",
      });
      await setDoc(doc(db, "audit_logs/log-A"), {
        userId: "user-A", tenantId: "tenant-A", action: "read",
      });
      await setDoc(doc(db, "audit_logs/log-B"), {
        userId: "user-B", tenantId: "tenant-B", action: "read",
      });
    });

    const userA = env.authenticatedContext("user-A").firestore();
    const adminA = env.authenticatedContext("admin-A").firestore();
    const adminB = env.authenticatedContext("admin-B").firestore();

    await check("tenant A member reads own project", getDoc(doc(userA, "projects/A-101")), true);
    await check("tenant A member reads own project stats", getDoc(doc(userA, "project_stats/A-101")), true);
    await check("tenant A member reads own analytics", getDoc(doc(userA, "analytics/ana-A")), true);
    await check("tenant A member reads own report", getDoc(doc(userA, "reports/report-A")), true);
    await check("tenant A member cannot read tenant B project despite poisoned projectScope", getDoc(doc(userA, "projects/B-202")), false);
    await check("tenant A member cannot read tenant B stats", getDoc(doc(userA, "project_stats/B-202")), false);
    await check("tenant A member cannot read tenant B analytics", getDoc(doc(userA, "analytics/ana-B")), false);
    await check("tenant A member cannot read tenant B report", getDoc(doc(userA, "reports/report-B")), false);
    await check("tenant A member cannot read tenant B audit log", getDoc(doc(userA, "audit_logs/log-B")), false);
    await check("tenant A admin reads own tenant user", getDoc(doc(adminA, "users/user-A")), true);
    await check("tenant A admin cannot read tenant B user", getDoc(doc(adminA, "users/admin-B")), false);
    await check("tenant B admin reads own tenant project", getDoc(doc(adminB, "projects/B-202")), true);
    await check("tenant A member cannot create audit entry for tenant B", setDoc(doc(userA, "audit_logs/spoof"), {
      userId: "user-A", tenantId: "tenant-B", action: "spoof",
    }), false);
    await check("tenant A member cannot write tenant B project stats", setDoc(doc(userA, "project_stats/B-202"), {
      projectId: "B-202", tenantId: "tenant-B", metric: 999,
    }), false);
    await check("tenant A member cannot rewrite own stats tenant ownership", setDoc(doc(userA, "project_stats/A-101"), {
      projectId: "A-101", tenantId: "tenant-B", metric: 999,
    }), false);
    await check("tenant A member cannot access legacy global settings", getDoc(doc(userA, "settings/global")), false);

    console.log(`Tenant isolation prototype: ${passed} passed, ${failed} failed.`);
    if (failed) process.exitCode = 1;
  } finally {
    await env?.cleanup();
  }
}
run().catch((error) => {
  console.error("Tenant isolation prototype failed to initialize:", error);
  process.exitCode = 1;
});

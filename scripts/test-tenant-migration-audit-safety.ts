/**
 * Fail-closed safety checks for the read-only tenant migration audit.
 * These cases must terminate before Firebase Admin initializes or contacts Firestore.
 */
import { spawnSync } from "node:child_process";
import firebaseConfig from "../firebase-applet-config.json";

const projectId = firebaseConfig.projectId;
const databaseId = firebaseConfig.firestoreDatabaseId || "(default)";
const cli = "node_modules/tsx/dist/cli.mjs";
const audit = "scripts/audit-multitenant-migration.ts";

const cases = [
  {
    name: "missing explicit confirmations",
    env: {},
    args: [],
    expected: "Audit not started.",
  },
  {
    name: "mismatched project confirmation",
    env: {
      FIREBASE_PROJECT_ID: projectId,
      FIRESTORE_DATABASE_ID: databaseId,
    },
    args: [
      `--confirm-project-id=not-the-configured-project`,
      `--confirm-database-id=${databaseId}`,
    ],
    expected: "Project confirmation does not match",
  },
  {
    name: "mismatched database confirmation",
    env: {
      FIREBASE_PROJECT_ID: projectId,
      FIRESTORE_DATABASE_ID: databaseId,
    },
    args: [
      `--confirm-project-id=${projectId}`,
      "--confirm-database-id=(default)",
    ],
    expected: "Database confirmation does not match",
  },
];

let failures = 0;
for (const testCase of cases) {
  const env = { ...process.env };
  delete env.FIREBASE_PROJECT_ID;
  delete env.FIRESTORE_DATABASE_ID;
  Object.assign(env, testCase.env);

  const result = spawnSync(
    process.execPath,
    [cli, audit, ...testCase.args],
    { cwd: process.cwd(), env, encoding: "utf8", timeout: 15_000 },
  );
  const output = `${result.stdout || ""}${result.stderr || ""}`;

  if (result.error || result.status === 0 || !output.includes(testCase.expected) || (result.stdout || "").trim()) {
    failures++;
    process.stderr.write(`FAIL ${testCase.name}: audit did not fail closed as expected.\n`);
  } else {
    process.stdout.write(`PASS ${testCase.name}: rejected before database initialization.\n`);
  }
}

if (failures > 0) {
  process.stderr.write(`Tenant audit safety checks failed: ${failures}/${cases.length}.\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Tenant audit safety checks passed: ${cases.length}/${cases.length}.\n`);
}

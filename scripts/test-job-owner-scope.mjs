import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../server.ts", import.meta.url), "utf8");
const jobsRoute = server.match(/app\.get\("\/api\/jobs"[\s\S]*?\n  \}\);/);
assert.ok(jobsRoute, "jobs route must exist");
assert.match(jobsRoute[0], /req\s+as\s+any\)\.user\?\.uid/, "jobs route must derive owner from verified request context");
assert.match(jobsRoute[0], /if\s*\(!ownerUid\)[\s\S]*?status\(401\)/, "jobs route must fail closed without owner UID");
assert.match(jobsRoute[0], /activeJobs\.values\(\)\)\.filter\(\(job: any\) => job\.ownerUid === ownerUid\)/, "active jobs must be owner-filtered");
assert.match(jobsRoute[0], /completedJobsHistory\.filter\(\(job: any\) => job\.ownerUid === ownerUid\)/, "job history must be owner-filtered");
assert.match(jobsRoute[0], /Interim user-level isolation only/, "scope limitation must be documented");

const insightsRouteStart = server.indexOf('app.post("/api/insights"');
assert.notEqual(insightsRouteStart, -1, "AI insights route must exist");
const insightsRoute = server.slice(insightsRouteStart);
assert.match(insightsRoute, /const ownerUid = \(req as any\)\.user\?\.uid/, "AI route must derive owner from verified request context");
assert.match(insightsRoute, /insights_\$\{ownerUid\}_\$\{projectName\}/, "AI cache key must be user-scoped");
assert.match(insightsRoute, /ownerUid,\s*type: 'ai_insights'/, "AI jobs must persist owner UID");

console.log("Job owner-scope source regression checks: 7 passed, 0 failed.");

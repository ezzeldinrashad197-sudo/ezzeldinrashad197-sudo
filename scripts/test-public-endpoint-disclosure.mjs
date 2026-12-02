import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../server.ts", import.meta.url), "utf8");
const health = server.match(/app\.get\(\["\/healthz", "\/api\/health", "\/_ah\/health"\][\s\S]*?\n  \}\);/);
assert.ok(health, "public health route must exist");
assert.match(health[0], /status:\s*"ok"/, "health status must remain available");
assert.match(health[0], /time:\s*new Date\(\)\.toISOString\(\)/, "health timestamp must remain available");
assert.doesNotMatch(health[0], /activeJobs|activeQueueCount/, "public health must not reveal internal queue size");

const report = server.match(/app\.get\("\/api\/verification-report"[\s\S]*?\n  \}\);/);
assert.ok(report, "verification report route must exist");
assert.match(report[0], /verifyAuthAndRole\(\["admin", "executive"\]\)/, "internal engineering verification report must require privileged authentication");

console.log("Public endpoint information-disclosure checks: 4 passed, 0 failed.");

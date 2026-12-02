import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../server.ts", import.meta.url), "utf8");
const route = server.match(/app\.get\("\/api\/metrics",[\s\S]*?\n  \}\);/);
assert.ok(route, "metrics route must exist");
assert.match(route[0], /verifyAuthAndRole\(\["admin", "executive", "pd", "dc"\]\)/, "existing monitoring roles must remain supported");
assert.match(route[0], /Operational telemetry is aggregate-only/, "aggregate-only privacy contract must be documented");
assert.match(route[0], /uptime:[\s\S]*?metrics:/, "operational telemetry must remain available");
assert.match(route[0], /circuitBreakerState:[\s\S]*?currentMemoryUsage:/, "circuit breaker and memory health metrics must remain available");
assert.doesNotMatch(route[0], /auditLogs\s*:|securityLogs/, "security event details must not be exposed through general telemetry");
assert.match(route[0], /process\.memoryUsage\(\)/, "runtime memory telemetry must remain available");

console.log("Metrics telemetry privacy source regression checks: 6 passed, 0 failed.");

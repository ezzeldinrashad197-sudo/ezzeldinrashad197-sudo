import fs from "node:fs";
import assert from "node:assert/strict";

const source = fs.readFileSync(new URL("../server.ts", import.meta.url), "utf8");
const routeStart = source.indexOf('app.get("/api/security-self-test"');
assert.notEqual(routeStart, -1, "Security self-test route must exist");
const routeEnd = source.indexOf('app.get("/api/export-performance-tests"', routeStart);
assert.notEqual(routeEnd, -1, "Security self-test route boundary must exist");
const route = source.slice(routeStart, routeEnd);
assert.match(route, /name:\s*"Multi-Tenant Data Isolation Enforcement"/, "Tenant isolation assertion must be present");
assert.match(route, /name:\s*"Multi-Tenant Data Isolation Enforcement"[\s\S]{0,180}?passed:\s*false/, "Unimplemented tenant isolation must fail closed");
assert.match(route, /NOT VERIFIED:[\s\S]{0,240}not yet wired into the production Express routes and the active Firestore rules/, "Reason must disclose that production enforcement is not wired");
assert.match(route, /testSuite:\s*"StructuSight Enterprise Security-Self-Test Suite v2\.2"/, "Self-test version must reflect the new assertion");
console.log("Security self-test honesty regression: 4 assertions passed.");

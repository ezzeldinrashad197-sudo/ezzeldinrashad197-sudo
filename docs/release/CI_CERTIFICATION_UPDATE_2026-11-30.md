# CI Certification Update — 2026-11-30

## Run identity and result

- Repository: `ezzeldinrashad197-sudo/ezzeldinrashad197-sudo`
- Branch: `fix/performance-kpi-fast-path`
- Tested commit: `2ef09e2f4454f253bbb1b91bd7d95ea5b5e531e7`
- GitHub Actions run: [46449006217](https://github.com/ezzeldinrashad197-sudo/ezzeldinrashad197-sudo/actions/runs/46449006217)
- Overall result: **SUCCESS**
- Evidence artifact ID: `15393606525`
- Artifact: `structusight-certification-evidence`

## Security fix verified

The critical `proxy-addr` dependency was pinned to `2.0.8` using a root npm override, and the lockfile was updated consistently.

Gate 0.12 passed:
- Resolved `proxy-addr` version is 2.0.8.
- Root Express resolves the patched package.
- Firebase Tools' Express dependency resolves the patched package.
- Regression behavior checks for IPv4-mapped IPv6 subnet matching passed.

The npm audit in this run reports **0 critical** findings. This is a verified reduction from the earlier audit that reported one critical `proxy-addr` finding.

## CI gates

The completed workflow reported success for:
- Strict `npm ci`.
- Dependency audit evidence capture.
- Tenant migration fail-closed safety.
- Security self-tests and information-disclosure checks.
- Spreadsheet upload resource-limit regression.
- Critical `proxy-addr` patched-version and behavior guard.
- TypeScript type integrity and lint.
- Architecture and SSOT compliance.
- Unit tests, mathematical invariants, and stress benchmarks.
- Authentication, tenant isolation, negative authorization tests, and Firestore Emulator rules.
- Two-tenant isolation prototype and server tenant authorization policy tests.
- Sequence, overdue, RFI, identity, classification, lifecycle, and provenance audits.
- PPTX presentation/export matrix audit.
- Backend metrics calculation engine.
- Authoritative NCR source workbook forensic reconciliation gate.
- End-to-end golden dataset parity and revision invariance.
- Production benchmark regression harness.
- Production build and asset verification.
- CI production entrypoint, health, and runtime smoke tests.
- Evidence artifact upload.

CI smoke tests are not a live Cloud Run production verification.

## Regression and performance evidence

From the attached evidence:
- Golden reference dataset: 770 records.
- Defined regression checks: 20 passed / 20 total; 0 failed.
- Defined verification-check compliance: 100%.
- Full regression suite duration: 2,471 ms.
- 10,000-record engine benchmark: 368.69 ms (SLA < 1,500 ms).
- 50,000-record engine benchmark: 1,855.43 ms (SLA < 5,000 ms).
- Throughput at 50,000 records: 26,948 records/second.
- Historical 7,619-row discipline invariant passed in its historical golden fixture.

**Coverage limitation:** instrumentation remains `NOT_INSTRUMENTED`. The 100% figure applies only to the 20 defined regression checks; it is not statement, branch, function, or total code coverage.

## Updated dependency audit

The npm audit artifact reports 46 findings:
- 0 critical
- 16 high
- 28 moderate
- 2 low

Important remaining findings:
- `xlsx` 0.18.5: two high findings (prototype pollution and ReDoS); npm audit reports no fix. This is a direct dependency in the workbook parser and must remain a release blocker until replaced or covered by a formally approved risk decision and compensating controls.
- `vite` 6.4.3: high findings with a non-major npm fix available; update to a patched compatible release and rerun build/dev-server tests.
- `pptxgenjs` 4.0.1 / `image-size`: high findings; npm suggests a major downgrade, which must not be applied blindly. Evaluate a patched image-size override only after checking API compatibility and PPTX regression.
- `firebase` and Firestore/gRPC chain: high findings; npm's suggested Firebase 9.14.0 is a major downgrade and must not be applied blindly.
- `@modelcontextprotocol/sdk`, `@fastify/busboy`, `body-parser`, `brace-expansion`, `browserslist`, `source-map-js`, and `zod`: high transitive findings with npm fixes available; resolve via compatible direct/transitive upgrades and verify lockfile plus tests.
- `firebase-admin`, `firebase-tools`, and `drizzle-kit`: moderate findings; npm suggestions include major-version changes for some paths and need compatibility review.

Never run `npm audit fix --force`. Resolve dependencies in controlled groups and preserve Firebase, workbook import, and PPTX export compatibility.

## Spreadsheet upload hardening — verified scope and limitations

The upload resource-limit gate passed. Current controls include:
- Maximum 20 selected files.
- 50 MiB maximum per selected file.
- 100 MiB aggregate selected input.
- Maximum 100 ZIP entries and 40 workbook entries.
- Per-entry expanded workbook limit, combined expanded limit, and compression-ratio checks.
- Sequential processing of selected files and workbook entries.
- The workbook parser is routed through a Web Worker where supported.

Remaining adversarial and integration work:
- Exercise actual ZIP central-directory metadata through the pinned JSZip version; current size metadata is obtained from JSZip internal `_data` fields.
- Reject duplicate normalized workbook paths, encrypted ZIPs, unsupported compression methods, nested ZIPs, and malformed archives explicitly.
- Confirm archive path traversal handling and behavior for metadata that is missing or inconsistent.
- Add worker timeout/termination and maximum sheet/row/cell limits to bound CPU and memory.
- Validate browser UI behavior with representative large files.
- Run the user's current corrected Shop Drawings and NCR workbooks through the actual upload and analytics/export flow. Those original workbook files were not present in this CI artifact, so this run does not establish that exact-file validation.

## Release boundary

This is a successful CI certification for the tested commit and defined fixtures. It is not evidence of a live production deployment or live Cloud Run verification.

PR #2 remains open and unmerged. No merge or production deployment is authorized by this report.

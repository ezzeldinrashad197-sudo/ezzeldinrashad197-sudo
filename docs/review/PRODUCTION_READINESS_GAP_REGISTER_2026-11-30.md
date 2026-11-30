# Production Readiness Gap Register — 2026-11-30

- Repository: `ezzeldinrashad197-sudo/ezzeldinrashad197-sudo`
- Reviewed branch: `fix/performance-kpi-fast-path`
- Evidence commit: `c8ab3b691211b3f6d3d133635e6f0663d6cc36a9`
- CI run: [46412948429](https://github.com/ezzeldinrashad197-sudo/ezzeldinrashad197-sudo/actions/runs/46412948429)
- Status: review record only; no production approval, merge, or deployment.

## 1. What the successful CI run establishes

The GitHub Actions run completed successfully. The production-hardening job reported 23 audit checks passed and zero failed. Its attached evidence pack reports:

- 20/20 golden-reference verification cases passed.
- Golden reference dataset size: 770 records.
- 10,000-record pure-engine benchmark: 389.4 ms against a 1,500 ms limit.
- 50,000-record pure-engine benchmark: 1,813.25 ms against a 5,000 ms limit.
- Throughput reported for the 50,000-record benchmark: 27,575 records/second.
- The evidence pack explicitly marks code coverage as `NOT_INSTRUMENTED`; statement, branch, function, and business-rule coverage percentages are null.

These are useful regression and performance results for the checked-in fixtures. They are not proof of current-workbook parity, production Cloud Run behavior, or tenant isolation.

## 2. Current-workbook parity gap — release blocker

The current user-supplied workbooks reviewed on 2026-11-30 have a newer population than the historical fixtures currently asserted by CI.

### NCR

Current corrected workbook:
- 604 physical rows.
- 477 unique NCR references.
- Each of the 477 reference groups has exactly one `Last Rev. = Yes` marker.

Historical CI fixture assertions in `scripts/test-ncr-authoritative-forensic.ts` still require:
- 588 physical rows.
- 465 unique NCR references.
- 465 latest-marker resolutions.

The historical test should remain available as a historical regression baseline. A separate, explicitly named current-workbook fixture/test is required; do not silently replace the historical expected values.

### Shop Drawings

Current corrected workbook:
- 7,699 physical rows.
- 4,740 valid distinct `(SUB Ref., DWG No.)` drawing-instance groups when blank drawing numbers are excluded.
- 249 STR rows have blank `DWG No.` and must remain visible as data-quality exceptions, not silently merged into drawing identities.

The current CI evidence pack still reports a historical cumulative discipline population of 7,619 rows. Its discipline counts are STR 2,423; INFR 493; ARCH 1,208; MECH 1,552; ELEC 737; LAND 1,206. These historical checks must be retained and separately supplemented with current-workbook parity tests.

### Required action

1. Preserve the historical NCR and Shop Drawings fixtures as immutable regression references.
2. Add separate versioned fixtures for the corrected 2026-11-30 workbooks.
3. Assert physical row counts, distinct identity counts, exactly-one latest markers, and data-quality exceptions.
4. For Shop Drawings, use `(SUB Ref., DWG No.)` as the drawing-instance identity; do not count the 249 blank-DWG STR rows as identified drawings.
5. Compare dashboard, register, cumulative report, monthly report, and export outputs against the same independently audited current-workbook baseline.

## 3. Security and architecture blockers

The current multi-tenant implementation inventory and ADR-001 explicitly state that implementation is pending. Known gaps include:

- Server authentication context does not yet carry a server-derived `tenantId` and authorized `projectScope`.
- Firestore project authorization does not yet compare the target project's tenant ownership with the authenticated user's tenant.
- `POST /api/metrics/calculate` accepts caller-supplied datasets without completed authoritative tenant/project authorization.
- `POST /api/insights` accepts caller-supplied analytics payloads without completed authoritative tenant/project authorization.
- Cross-tenant emulator/API tests for same project IDs across tenants and tenant/project spoofing are still required.

These are release blockers for a multi-tenant production release. Documentation and prototype rules do not constitute deployed enforcement.

## 4. Dependency and static-analysis findings

The CI log reported 47 npm audit findings: 2 low, 28 moderate, 16 high, and 1 critical. The evidence available in this run does not identify the exact advisory IDs, affected dependency paths, or whether the critical finding is production-reachable. Do not run `npm audit fix --force` as a blanket remediation. Capture a full audit report, classify direct/transitive and runtime/dev exposure, then plan compatible targeted upgrades with regression testing.

The engineering scan also reported a circular dependency:
`src/utils/calculations.ts` -> `src/analytics/calculationFoundation.ts` -> `src/analytics/ncr/ncrEngine.ts` -> `src/utils/calculations.ts`.

The CI log also reported 4% duplication against a 3% threshold and a SonarCloud security rating of B where the target is A. Exact issue locations and rule IDs must be exported before remediation. Protected calculation/NCR/security baseline files must not be edited without governance approval.

## 5. Deployment and certification boundary

The successful deployment audit exercises the built application and server startup in the CI runner. It does not verify the live Cloud Run service, production Firestore rules, real tenant isolation, live secrets/IAM configuration, or data parity against the current workbooks.

No merge or deployment is authorized by this report.

## 6. Ordered release gates

1. **Current source parity:** add separate current-workbook tests while preserving historical baselines.
2. **Critical dependency:** identify and remediate the critical npm advisory; then address high findings by risk and reachability.
3. **Authorization:** implement server-derived tenant/project context and enforce it across API, Firestore, jobs, cache, AI, and exports.
4. **Cross-tenant tests:** prove allowed same-tenant access and denied cross-tenant reads/writes/spoofing using at least two tenants.
5. **Static analysis:** resolve or formally disposition the circular dependency, Sonar security findings, and duplication threshold.
6. **Production verification:** test the exact reviewed commit against a controlled staging environment, then obtain explicit release approval.

## 7. Governance

This document is a review register, not a certification. It does not modify calculation outputs, immutable artifacts, protected security baselines, or production resources. Any change to protected files requires the documented governance approval and regenerated evidence.

# Dependency Audit Triage — 2026-11-30

- Repository: `ezzeldinrashad197-sudo/ezzeldinrashad197-sudo`
- Branch: `fix/performance-kpi-fast-path`
- Source commit: `7c02bf7234aab249838a73f4dcd3d4aa1ee54c3b`
- Evidence: GitHub Actions run [46432279799](https://github.com/ezzeldinrashad197-sudo/ezzeldinrashad197-sudo/actions/runs/46432279799), artifact `structusight-certification-evidence` (artifact ID `15386440237`), file `npm-audit-report.json`.
- Scope: dependency inventory and remediation triage only. No dependency or runtime code was changed by this report.

## 1. Captured result

The CI audit examined 1,115 installed packages and reported 47 vulnerability findings:

| Severity | Findings |
|---|---:|
| Critical | 1 |
| High | 16 |
| Moderate | 28 |
| Low | 2 |
| **Total** | **47** |

The report was successfully included in the CI evidence artifact. The audit step is intentionally non-blocking, so the successful workflow does not mean the dependency vulnerabilities are resolved.

## 2. Highest-priority findings

### Critical

- `proxy-addr`, installed at `node_modules/proxy-addr`, affected range 1.1.0–2.0.7.
- Advisory: [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h).
- CVSS 3.1 score reported by npm: 9.1. The issue concerns IP spoofing involving IPv4-mapped IPv6 trust subnets.
- The lockfile identifies two parents: root `express` 5.2.1 (`proxy-addr: ^2.0.7`) and nested `firebase-tools/node_modules/express` 4.22.3 (`proxy-addr: ~2.0.7`); both currently resolve to `proxy-addr` 2.0.7. The npm advisory affects versions below 2.0.8, and npm reports a fix is available. A targeted override to a verified 2.0.8+ release is a candidate, but it must be applied through a lockfile-consistent install and tested for both Express trees, including proxy-trust behavior.

### High — direct runtime dependencies

| Package | Locked version | Finding | Triage |
|---|---:|---|---|
| `xlsx` | 0.18.5 | Prototype pollution and ReDoS; [GHSA-4r6h-8v6p-xvw6](https://github.com/advisories/GHSA-4r6h-8v6p-xvw6), [GHSA-5pgg-2g8v-p4x9](https://github.com/advisories/GHSA-5pgg-2g8v-p4x9) | npm reports no fix. Treat spreadsheet ingestion as a priority risk. Evaluate a maintained compatible parser or supported vendor release; do not silently swap libraries without regression tests against real project workbooks. |
| `vite` | 6.4.3 | Multiple advisories, including Windows editor command handling and filesystem exposure; [GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm) | npm reports a fix. Update within a supported compatible range and run build/dev-server security regression checks. |
| `pptxgenjs` | 4.0.1 | High finding inherited from `image-size`, including parser denial-of-service advisories [GHSA-5p2g-fcmc-qvqq](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq) and [GHSA-w3rx-r6r6-pgpr](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr) | npm suggests 4.0.0, which is a downgrade from the locked 4.0.1. Do not apply automatically. Inspect the transitive graph and test a safe override or supported package release. |
| `firebase` | 12.14.0 | High finding through Firestore / gRPC dependency chain | npm suggests 9.14.0, a major downgrade. Treat this recommendation as unsafe without a deliberate Firebase compatibility review. |
| `@firebase/rules-unit-testing` | 5.0.2 (dev dependency) | High finding inherited through Firebase | npm suggests 2.0.7, a major downgrade. Upgrade only after emulator API and rules-test compatibility checks. |

Other direct packages reported by the audit include `firebase-admin` 14.3.0 (moderate), `firebase-tools` 15.36.0 (dev dependency, moderate), and `drizzle-kit` 0.31.10 (dev dependency, moderate). Their transitive advisories must be assessed by runtime exposure and dependency path, not package name alone.

## 3. Important interpretation limits

- The npm JSON report provides the installed package node and vulnerability metadata, but this triage does not establish exploitability in the deployed Cloud Run revision.
- The audit output did not provide a dependable production-versus-development flag for every transitive finding. Direct dependency classification above was cross-checked against `package.json`; transitive reachability still requires dependency-path inspection.
- `npm audit fix --force` must not be used. Several suggested fixes are major downgrades (Firebase, Firebase Rules Unit Testing, Firebase Tools, PptxGenJS, Drizzle Kit) and could break runtime or test behavior.
- The `xlsx` finding has no npm-reported automatic fix. This is especially relevant because spreadsheet import is a core product function.
- This audit was generated in CI on 2026-11-30. Re-run it after any dependency changes; advisory databases and lockfile resolution can change.

## 4. Safe remediation sequence

1. Resolve the `proxy-addr` parent path and patch to a verified fixed release; add tests for trusted proxy configuration and spoofed IPv4-mapped IPv6 addresses.
2. Contain spreadsheet-import risk immediately: enforce upload byte limits, ZIP entry count and expanded-size limits, reject malformed archives, and process untrusted workbooks with bounded resource usage. These controls must be verified in the actual upload path.
3. Decide the `xlsx` strategy: compatible maintained parser/vendor release or a controlled migration. Preserve workbook semantics and test the current corrected Shop Drawings and NCR workbooks.
4. Patch Vite and review the Firebase/PPTX dependency trees without major downgrades.
5. Re-run lint, unit/integration tests, workbook forensic reconciliation, PDF/PPTX/XLSX export parity, emulator security tests, build, and CI audit.
6. Re-run SonarCloud Quality Gate. A green GitHub Actions job does not override a failed SonarCloud gate.

## 5. Release status

Dependency remediation remains **OPEN**. This report is evidence capture and prioritization, not a security fix. No protected calculation/security baseline was changed. No merge or production deployment is authorized by this report.

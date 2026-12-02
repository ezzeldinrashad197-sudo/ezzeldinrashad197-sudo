# Dependency Audit Triage — refreshed 2026-12-01

- Repository: `ezzeldinrashad197-sudo/ezzeldinrashad197-sudo`
- Branch: `fix/performance-kpi-fast-path`
- Reviewed commit: `fab62f0961a025429a9684a5482592e859babd43`
- Evidence: GitHub Actions run [46602610194](https://github.com/ezzeldinrashad197-sudo/ezzeldinrashad197-sudo/actions/runs/46602610194), artifact `structusight-certification-evidence`, artifact ID `15464243789`, file `npm-audit-report.json`.
- Scope: refreshed dependency inventory and remediation triage. No dependency or runtime code was changed by this report.

## 1. Current captured result

The audit reports 47 findings across 1,284 dependency entries:

| Severity | Findings |
|---|---:|
| Critical | 1 |
| High | 16 |
| Moderate | 28 |
| Low | 2 |
| **Total** | **47** |

Dependency entries (prod 622, dev 480, optional 243, peer 3) are inventory counts, not vulnerability counts. The CI audit step is non-blocking; a green workflow does not mean these findings are resolved.

## 2. Critical finding — cross-spawn

- Installed node: `node_modules/cross-spawn` version `7.0.6`.
- Advisory: [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), command injection on Windows when spawning batch files.
- Reported affected range: `>=7.0.0 <7.1.0`; npm reports an automatic fix is available.
- Lockfile marks this node `devOptional: true`. Observed dependency paths include `@modelcontextprotocol/sdk` and `foreground-child` (also devOptional), and `cross-env` (dev). `firebase-tools` is itself a dev dependency.
- Interpretation: current lockfile evidence points to development/optional dependency paths, but this alone is not a definitive production reachability analysis. Do not label this as confirmed production exposure or as harmless. Capture and inspect a production-only audit (`npm audit --omit=dev`) and the actual deployed runtime dependency tree before closing it.
- Remediation: use npm's compatible non-breaking fix, regenerate the lockfile through a clean install, inspect all resolved parents, and rerun the complete CI suite. Do not hand-edit lockfile versions.

## 3. High findings

| Package | Locked version | Finding / fix status | Safe disposition |
|---|---:|---|---|
| `xlsx` | 0.18.5 | Prototype pollution and ReDoS; [GHSA-4r6h-8v6p-xvw6](https://github.com/advisories/GHSA-4r6h-8v6p-xvw6), [GHSA-5pgg-2g8v-p4x9](https://github.com/advisories/GHSA-5pgg-2g8v-p4x9); no npm automatic fix | Core spreadsheet ingestion dependency. Keep migration/vendor replacement as a deliberate compatibility project; do not silently swap parsers. Maintain strict upload controls and adversarial workbook tests. |
| `vite` | 6.4.3 | Multiple advisories; affected through 6.4.3; compatible fix reported available | Update within the supported major range, regenerate lockfile, then run lint, build, dev-server security checks and full CI. |
| `firebase` | 12.14.0 | High findings through Firestore/gRPC dependency chain; npm proposes 9.14.0 (major downgrade) | Do not apply npm's proposed downgrade. Review Firebase SDK advisories and supported patched release path separately. |
| `@firebase/rules-unit-testing` | 5.0.2 | High finding inherited through Firebase; npm proposes 2.0.7 (major downgrade) | Do not downgrade automatically. Validate emulator API compatibility before any deliberate migration. |
| `pptxgenjs` | 4.0.1 | High finding inherited from `image-size`; npm proposes 4.0.0 (downgrade) | Do not downgrade blindly. Inspect and test a compatible transitive resolution or supported package release. |

## 4. Other direct dependency findings

- `firebase-admin` 14.3.0: moderate finding through `@google-cloud/storage`; npm reports a fix is available. Evaluate a compatible update within the declared `^14.0.0` range and test Admin SDK, Firestore and Storage integration.
- `firebase-tools` 15.36.0: development dependency; moderate findings. Do not accept suggested major downgrades without emulator/toolchain compatibility testing.
- `drizzle-kit` 0.31.10: development dependency; moderate findings. Do not accept suggested major downgrades without migration-tool compatibility testing.
- Additional transitive findings must be triaged by exact parent path and whether the dependency is present in the deployed runtime, not by package name alone.

## 5. Previously critical proxy-addr finding — remediated in current branch

The earlier `proxy-addr` critical advisory was addressed with an override to version `2.0.8`. The current CI test `scripts/test-proxy-addr-patch.ts` checks the application root and Express resolution, checks Firebase Tools' nested Express when present, and verifies IPv4-mapped IPv6 subnet behavior. The current lockfile and test therefore no longer support describing `proxy-addr` 2.0.7 as the active critical finding. Keep this regression test in place.

## 6. Interpretation and release limits

- The audit report does not establish exploitability in the deployed Cloud Run revision.
- The `devOptional` marker is useful evidence, but production-only audit and runtime dependency-tree inspection are still required before closing the `cross-spawn` item.
- The `xlsx` dependency remains a material risk because it is directly used for workbook processing and has no npm-reported automatic fix. Upload byte, archive entry, and expanded-size controls reduce exposure but do not replace a maintained parser.
- ZIP handling still has a separate preventive-bound gap: the current JSZip flow materializes decompressed workbook content before the post-inflation actual-byte check. See `docs/security/ZIP_RUNTIME_RESOURCE_ENFORCEMENT_GAP_2026-11-30.md`. Do not claim decompression-bomb protection is fully enforced until bounded streaming or isolated hard resource limits are demonstrated.
- Regression compliance of 20/20 and a passing certification workflow are not equivalent to 100% code coverage; coverage instrumentation remains `NOT_INSTRUMENTED`.

## 7. Recommended next sequence

1. Capture `npm audit --omit=dev --json` from the same clean lockfile and compare it with the full audit; inspect the production install/runtime dependency tree.
2. Apply compatible fixes for `vite` and `firebase-admin) in a controlled dependency-only change, then run the complete certification workflow.
3. Resolve `cross-spawn` with npm's compatible fix and confirm it is absent from production runtime dependencies where appropriate.
4. Keep the `xlsx` parser decision explicit; do not change workbook semantics or the corrected Shop Drawings/NCR ground truth.
5. Implement and test preventive ZIP decompression limits in the actual upload path before calling ZIP resource protection complete.
6. Re-run dependency audit, regression, emulator, export, and deployment smoke tests; inspect SonarCloud Quality Gate separately.

## 8. Release disposition

**Dependency remediation: OPEN.** The current CI evidence is useful and the previous `proxy-addr` critical issue is patched, but the current audit still reports one critical, 16 high, 28 moderate, and two low findings. No merge or production deployment is authorized by this report.
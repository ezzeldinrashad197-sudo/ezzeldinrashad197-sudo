# ZIP Runtime Resource Enforcement Gap — 2026-11-30

- Repository: `ezzeldinrashad197-sudo/ezzeldinrashad197-sudo`
- Branch: `fix/performance-kpi-fast-path`
- Reviewed commit: `410d9ebbbab94df23f19464e62715985332c4b38`
- CI evidence: [run 46453815544](https://github.com/ezzeldinrashad197-sudo/ezzeldinrashad197-sudo/actions/runs/46453815544), conclusion: success.
- Evidence artifact: `structusight-certification-evidence`, artifact ID `15395306065`.
- Scope: source-code review of the actual ZIP upload path. This is a security finding and remediation plan, not a claim that an exploit has been demonstrated.

## 1. Current controls observed

`src/utils/uploadLimits.ts` currently defines:
- Maximum 20 selected files.
- Maximum 50 MiB per input file and 100 MiB combined compressed input.
- Maximum 100 ZIP entries and 40 workbook entries.
- Maximum 100 MiB declared expanded size per workbook and 250 MiB combined expanded workbook size.
- Maximum declared compression ratio of 100:1.
- Path traversal, normalized duplicate path, Windows drive path, dot-segment, and NUL-character checks.
- A post-inflation actual-byte accumulator with per-entry and aggregate limits.

`src/utils/multiFileParser.ts` applies selection validation before processing and processes selected files sequentially. It validates ZIP entry metadata before iterating workbook entries.

## 2. Verified enforcement gap

The current ZIP flow is:

1. `new JSZip().loadAsync(file)` parses/loads the archive.
2. The code enumerates `contents.files` and only then calls `validateZipEntries(...)`.
3. For each workbook, it calls `zipEntry.async('blob')`, which materializes the fully decompressed entry as a Blob.
4. Only after that materialization does it call `addActualZipExpandedBytes(..., blob.size)`.

Therefore:
- ZIP entry-count validation occurs after JSZip has already loaded and parsed the archive structure.
- The actual expanded-byte check occurs after the current entry has already been decompressed into a Blob.
- The metadata checks reduce risk for honest and conventionally formed archives, but they do not prove a hard pre-allocation memory bound.
- The post-inflation byte counter is a useful consistency check, not a preventive decompression limit.

This distinction matters: a successful unit test for `addActualZipExpandedBytes` proves the accumulator rejects an over-limit number; it does not prove that the decompressor stopped before allocating the over-limit output.

## 3. Recommended remediation

Do not claim ZIP-bomb protection is complete until one of these designs is implemented and tested:

### Preferred: bounded streaming extraction

Use an extraction path that can stop decompression as soon as an output byte budget is exceeded. Enforce:
- Per-entry output cap while bytes are emitted.
- Aggregate output cap across the archive.
- Entry-count cap while reading central-directory/local-entry metadata, before materializing all entry objects where the chosen library permits.
- Cancellation and cleanup on limit breach.
- Explicit handling for malformed, encrypted, unsupported-compression, truncated, and CRC-invalid archives.

### Acceptable alternative: isolated extraction worker with hard resource limits

If the browser/library cannot provide bounded streaming output, move extraction into an isolated worker and enforce a hard memory/time budget at the worker or hosting boundary. A post-decompression size check alone is insufficient.

Do not simply raise the current limits. Do not rely only on declared ZIP metadata or compression ratio.

## 4. Required regression tests

Add integration tests against the real `processMultiUpload` path, not only pure validation helpers:

1. Normal ZIP with multiple supported Excel workbooks imports and reconciles.
2. Declared expanded size over the per-entry cap is rejected before inflation.
3. Declared aggregate expanded size over the cap is rejected before inflation.
4. An archive with deceptive/inconsistent metadata cannot cause output beyond the enforced streaming/worker budget.
5. Entry-count flood is rejected within a bounded resource budget.
6. Truncated, malformed, encrypted, CRC-invalid, and unsupported-compression archives fail safely.
7. Cancellation/exception always releases resources and resets the upload UI.
8. Existing Shop Drawings and NCR workbook behavior remains unchanged.

Record peak memory, elapsed time, and actual emitted expanded bytes for adversarial tests. A test that only asserts an error message is not sufficient.

## 5. Dependency audit evidence from the same CI run

The uploaded `npm-audit-report.json` reports 46 findings across 1,115 installed packages:
- Critical: 0
- High: 16
- Moderate: 28
- Low: 2

The prior critical `proxy-addr` finding is no longer present in this audit after the pinned 2.0.8 override and associated regression test. The direct `xlsx` dependency remains at 0.18.5 and is still reported high with no npm automatic fix. Vite is still reported high at the current locked version. The audit step is non-blocking; green CI does not mean these findings are remediated.

## 6. CI results and their limits

Run 46453815544 completed successfully. Its evidence reports:
- 20/20 defined golden regression checks passed with zero variance.
- 10k pure-engine benchmark: 467.07 ms (SLA 1,500 ms).
- 50k pure-engine benchmark: 2,256.44 ms (SLA 5,000 ms).
- Throughput: 22,159 records/second.
- Coverage instrumentation: `NOT_INSTRUMENTED`.

These are useful automated results, but the benchmark is a pure-engine test, not a full end-to-end Cloud Run load test. The golden dataset is not the user's current corrected project workbook.

## 7. Release disposition

**ZIP resource-exhaustion protection: OPEN — preventive bound not yet demonstrated.**

**Dependency remediation: OPEN — 16 high and 28 moderate findings remain.**

No protected parser/calculation baseline was modified by this review. No PR merge or production deployment is authorized by this report.

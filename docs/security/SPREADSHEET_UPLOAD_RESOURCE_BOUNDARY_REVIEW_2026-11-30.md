# Spreadsheet Upload Resource-Boundary Review — refreshed 2026-12-01

- Repository: `ezzeldinrashad197-sudo/ezzeldinrashad197-sudo`
- Branch: `fix/performance-kpi-fast-path`
- Reviewed head: `1077ae036bc851115bfcae7b78bf4279a4065c59`
- Files inspected: `src/hooks/useUpload.ts`, `src/utils/multiFileParser.ts`, `src/utils/uploadLimits.ts`, `src/utils/parser.ts`, `src/analytics/ei/eiLogEngine.ts`, `scripts/test-upload-limits.ts`, and `.github/workflows/ci.yml`.
- This is a refreshed source review. No parser, upload, or calculation runtime code was modified.

## 1. Controls now present (correction to the 2026-11-30 review)

The earlier review described an older code state. The current branch has since added explicit upload validation and sequential processing. The following controls are present:

- Maximum 20 selected files.
- Maximum 50 MiB per selected file and 100 MiB combined compressed input.
- ZIP maximum 100 entries and 40 eligible workbook entries.
- ZIP workbook maximum 100 MiB declared expanded size per entry and 250 MiB combined declared expanded size.
- Declared compression ratio limit of 100:1 for entries larger than 1 MiB.
- ZIP workbook path checks for absolute paths, Windows drive paths, dot segments, NUL characters, and duplicate normalized case-insensitive paths.
- Actual expanded-byte accumulator checks per entry and aggregate total.
- `processMultiUpload` validates selection before processing and processes selected files sequentially.
- ZIP workbook entries are extracted and parsed sequentially (not with the earlier four-at-a-time pattern).
- `useUpload.handleFileUpload` resets loading state and clears the file input in `finally`.
- Excel parsing uses a worker pool capped at 1–4 workers according to hardware concurrency, with queued tasks.

The current CI includes Gate 0.11 (`npm run test:upload-limits`). The tests cover selection limits, declared metadata, traversal/path collision checks, and the arithmetic accumulator boundary.

## 2. Remaining ZIP preventive-bound gap — still open

The current ZIP flow in `src/utils/multiFileParser.ts` is:

1. `new JSZip().loadAsync(file)` loads/parses the archive.
2. Only after loading does the application enumerate `contents.files` and call `validateZipEntries`.
3. Each workbook entry is materialized using `zipEntry.async('blob')`.
4. Only after the Blob is fully materialized does `addActualZipExpandedBytes(..., blob.size)` enforce actual expanded-byte limits.
5. The Blob is then wrapped in a File and passed to the workbook parser.

Consequences:
- The entry-count cap is applied after JSZip has parsed and constructed the archive entry collection.
- Declared expanded-size and compression-ratio checks are useful pre-extraction metadata checks, but they rely on archive metadata.
- The actual-byte accumulator is a post-materialization consistency check; it does not stop the decompressor before an over-limit Blob has been allocated.
- Therefore the current code does not yet demonstrate a hard preventive decompression-memory bound.

**Disposition: OPEN.** Do not describe ZIP-bomb/resource-exhaustion protection as fully preventive until bounded streaming extraction or isolated extraction with hard memory/time limits is implemented and adversarially tested.

## 3. Remaining workbook parser resource limits

The current worker pool limits concurrent parser workers to at most four, and the upload path processes files sequentially. However, the inspected worker protocol and parser path do not establish explicit application-level limits for:
- maximum worksheet count,
- maximum rows/cells parsed from a workbook,
- maximum parser execution time or cancellation,
- maximum total parsed rows across a multi-file selection.

These are defense-in-depth opportunities. Their practical priority should be assessed against the actual workbook formats and measured browser resource use; do not treat their absence as proof of a demonstrated exploit.

## 4. Memory-copy observation

For each workbook, `parseWorkbookFile` first reads `file.arrayBuffer()` and registers it with `registerPlatformWorkbookBuffer`. That registration stores a `buffer.slice(0)` copy. The normal `parseExcelFile(file)` path then reads the File again to obtain the parser buffer (and transfers it to a worker when workers are available).

This means the path can temporarily hold multiple full-size representations of the same workbook. The registration cache is used by the EI log workflow, so removing it or changing its semantics without tracing consumers would be unsafe. A future optimization should determine whether the cache can accept a transferable/owned buffer or be populated only for the relevant source workbook, while preserving EI behavior.

## 5. Required adversarial integration tests

The current `scripts/test-upload-limits.ts` tests validation helpers; it does not exercise the complete ZIP decompression path. Before closing this item, add tests against the real `processMultiUpload` flow:

1. Normal ZIP with multiple supported Excel workbooks imports and reconciles.
2. Declared per-entry and aggregate expanded sizes over the caps are rejected before inflation.
3. A deceptive/inconsistent archive cannot cause emitted decompressed output beyond a hard byte budget.
4. Entry-count floods are rejected within a bounded resource budget.
5. Malformed, truncated, encrypted, CRC-invalid, and unsupported-compression archives fail safely.
6. Cancellation and exceptions release resources and always reset the upload UI.
7. A workbook with excessive sheet/row/cell counts or excessive parse time is bounded safely.
8. Shop Drawings and authoritative NCR parsing, reconciliation, and export behavior remain unchanged.

Record actual emitted expanded bytes, peak memory where measurable, elapsed time, and parsed row count. An assertion that only checks an error message is insufficient.


## 6.1 EI source-buffer selection — compatibility question requiring a test

The upload path calls `registerPlatformWorkbookBuffer(rawBuf, file.name)` from `parseWorkbookFile` for every direct workbook and every extracted workbook. The EI module stores a single global `cachedPlatformWorkbook`; each registration replaces the previous buffer. The EI return-date recovery path later reads that single cached workbook and generates EI evidence from it.

Therefore, when a user uploads multiple workbooks in one selection (or multiple workbooks from a ZIP), the buffer used by EI recovery is the last workbook parsed, not a collection of all uploaded sources. This is an observed data-flow property, not yet a proven defect: the intended product contract may deliberately define one authoritative platform workbook.

Before changing it, confirm the expected workflow with tests:
- Upload one Shop Drawings workbook: EI return-date recovery uses that workbook.
- Upload Shop Drawings plus unrelated DOC/NCR workbooks in both selection orders: confirm whether EI must still use Shop Drawings.
- Upload a ZIP containing multiple registers: confirm which source is authoritative and whether source identity is preserved.
- Upload a workbook without an EI sheet after a workbook with an EI sheet: verify whether the cache is expected to retain the earlier valid EI source or intentionally switch to the latest workbook.

If the contract is “the Shop Drawings source workbook”, the safe future design is to select/cache by an explicit authoritative register identity (and preserve the filename/provenance), rather than relying on last-write-wins. Do not implement that change until the product rule is confirmed and regression-tested.

## 6. Data-governance compatibility constraints

Do not change:
- authoritative NCR classification, unique-reference grouping, or open/closed definitions;
- Shop Drawings identity based on `(SUB Ref., DWG No.)`;
- protected calculation engines or revision-resolution rules;
- historical source datasets or certified expected results.

Any upload hardening must be validated against the corrected authoritative project workbooks and the existing forensic/regression suite. The current review does not independently re-certify those workbook contents.

## 7. Release disposition

**Selection limits and sequential processing: PRESENT and covered by helper-level CI tests.**

**ZIP decompression preventive bound: OPEN — actual decompression still occurs before the actual-byte accumulator check.**

**Workbook parse time/row/sheet bounds: OPEN — not demonstrated in the inspected path.**

**Memory-copy reduction: OPTIMIZATION CANDIDATE — requires EI cache compatibility tracing.**

**EI source-buffer selection: NEEDS PRODUCT-CONTRACT TEST — current last-write-wins behavior is confirmed; intended source-selection rule is not yet confirmed.**

No production upload/parser behavior was changed in this review. No PR merge or production deployment is authorized by this document.

## 6.2 EI cache provenance and cross-workbook matching — additional source trace

A deeper trace of `generateEILogFromSubmittalRows` confirms two important details:

- The recovery function reads the single cached workbook without checking whether `cachedWb.fileName` corresponds to the active `rows` dataset or to any row's `sourceWorkbookName`.
- It builds recovery maps keyed by normalized `SUB Ref.` + revision, and a second fallback map keyed only by normalized `SUB Ref.`. The fallback application does not verify workbook identity, sheet identity, or drawing identity before supplying a missing return date.

The existing EI test suite exercises recovery after explicitly registering one matching Shop Drawings workbook. The inspected scenario does not establish multi-file selection-order behavior or prove that the cached workbook belongs to the active dataset.

This raises a narrower compatibility risk than “last workbook wins” alone: if the cached workbook is unrelated to the active dataset but contains a matching SUB Ref. (or a colliding reference), a missing response date may be filled from that unrelated workbook. This is a code-path risk, not evidence that the current project files contain such a collision or that users have already received incorrect output.

**Required tests before remediation:**
1. Matching active Shop Drawings workbook and rows: current recovery behavior remains unchanged.
2. Unrelated cached workbook with no matching SUB Ref.: no date is injected.
3. Unrelated cached workbook with the same SUB Ref. but a different return date: no cross-source date is injected unless the product contract explicitly allows it.
4. Same SUB Ref. and revision across different workbooks and drawings: verify the intended source key and prevent ambiguous fallback.
5. Multi-file selection permutations (Shop Drawings before/after DOC, NCR, or another register) produce deterministic EI results tied to the authoritative source.
6. A later workbook without an EI-compatible register must not silently displace a valid source unless that is the explicitly approved rule.

**Safe design direction:** bind the raw workbook buffer to an explicit upload/source identity and pass that identity into EI generation; only use recovery evidence whose provenance matches the active Shop Drawings dataset. If a source cannot be identified unambiguously, preserve the missing date and surface a validation warning rather than borrowing a value from an unrelated workbook. This is a recommendation for a future tested change, not a runtime modification in this commit.

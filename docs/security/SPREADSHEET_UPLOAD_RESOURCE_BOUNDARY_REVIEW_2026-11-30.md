# Spreadsheet Upload Resource-Boundary Review — 2026-11-30

- Reviewed branch: `fix/performance-kpi-fast-path`
- Reviewed head: `55c48c3696b6734290394551f816a87c142a32e1`
- Scope: static review of `src/hooks/useUpload.ts`, `src/utils/multiFileParser.ts`, and `src/utils/excelParser.worker.ts`.
- No runtime code changed in this review.

## Confirmed implementation observations

1. `useUpload.handleFileUpload` passes the entire browser FileList to `processMultiUpload` without checking file count, per-file byte size, or aggregate byte size.
2. `processMultiUpload` creates a `Promise.all` over every selected file. Therefore, top-level upload concurrency is unbounded by this function.
3. For ZIP uploads, `JSZip.loadAsync(file)` is called before any explicit archive-entry count, declared uncompressed-size, compression-ratio, or path validation.
4. Every eligible XLSX/XLS entry is selected, and up to four entries per ZIP are expanded concurrently. Multiple ZIP files can be expanded concurrently because of the outer `Promise.all`.
5. Extracted entries are converted to Blob/File, read into ArrayBuffers for workbook registration, and then parsed. This can create multiple in-memory copies of untrusted workbook content.
6. `excelParser.worker.ts` catches parser exceptions and returns an error, but the worker protocol does not impose byte, sheet-count, row-count, or execution-time limits.

These observations establish missing explicit resource boundaries in the reviewed code path. They do not by themselves prove a remotely exploitable vulnerability; practical impact depends on browser memory, ZIP structure, file sizes, and surrounding UI constraints.

## Recommended containment controls

Implement and test the following in a dedicated change:

- Reject uploads above a documented file-count limit.
- Enforce per-file and aggregate compressed-byte limits before reading file contents.
- For ZIP files, inspect central-directory metadata and reject excessive entry counts, total declared uncompressed bytes, per-entry size, and suspicious compression ratios before extraction.
- Reject encrypted archives, unsupported compression methods, path traversal names, and duplicate normalized entry paths.
- Bound total extracted workbook count and total parsed rows; do not let a ZIP bypass the same limits applied to direct files.
- Bound concurrency across all selected files, not only entries within each archive.
- Avoid retaining redundant full ArrayBuffer copies where the workbook registration cache does not require them.
- Ensure UI loading state is reset in a `finally` block and clear the file input after success/failure so the same file can be selected again.
- Add tests for oversized direct files, oversized aggregate selection, ZIP bomb metadata, excessive entry counts, nested ZIPs, malformed archives, duplicate paths, and concurrency limits.

## Product compatibility requirements

Before shipping upload controls, verify with the authoritative project files:
- Current Shop Drawings workbook: 7,699 physical rows; drawing-instance identity uses `(SUB Ref., DWG No.)`; 249 STR rows have blank DWG No. and must remain visible as exceptions, not silently counted as drawing instances.
- Current NCR workbook: 604 physical rows, 477 unique NCR references, and exactly one `Last Rev. = Yes` per reference group.
- Historical fixture tests must remain unchanged and separately versioned.
- Verify dashboard, register, filters, KPI calculations, and PDF/PPTX exports remain consistent after parsing.

## Release gate

**Status: OPEN — code change and adversarial tests still required.**

Do not treat the successful CI run as proof that untrusted spreadsheet/ZIP resource exhaustion is mitigated. Do not replace `xlsx` or change protected calculation engines as part of this containment task without compatibility tests and review. No merge or production deployment is authorized by this document.

export const UPLOAD_LIMITS = Object.freeze({
  maxSelectedFiles: 20,
  maxFileBytes: 50 * 1024 * 1024,
  maxTotalInputBytes: 100 * 1024 * 1024,
  maxZipEntries: 100,
  maxWorkbookEntriesPerZip: 40,
  maxZipEntryBytes: 100 * 1024 * 1024,
  maxZipExpandedBytes: 250 * 1024 * 1024,
  maxCompressionRatio: 100,
});

export interface ZipEntryResourceMetadata {
  name: string;
  isDirectory: boolean;
  compressedBytes?: number;
  uncompressedBytes?: number;
}

export const validateUploadSelection = (files: Array<{ name: string; size: number }>): void => {
  if (files.length > UPLOAD_LIMITS.maxSelectedFiles) throw new Error(`Too many files selected (maximum ${UPLOAD_LIMITS.maxSelectedFiles}).`);
  let totalBytes = 0;
  for (const file of files) {
    if (!Number.isFinite(file.size) || file.size < 0) throw new Error(`Invalid file size: ${file.name}`);
    if (file.size > UPLOAD_LIMITS.maxFileBytes) throw new Error(`File exceeds the 50 MB limit: ${file.name}`);
    totalBytes += file.size;
  }
  if (totalBytes > UPLOAD_LIMITS.maxTotalInputBytes) throw new Error('Selected files exceed the 100 MB combined limit.');
};

export const validateZipEntries = (entries: ZipEntryResourceMetadata[]): ZipEntryResourceMetadata[] => {
  if (entries.length > UPLOAD_LIMITS.maxZipEntries) throw new Error('ZIP archive contains too many entries (maximum 100).');
  const workbooks = entries.filter((entry) => {
    const lower = entry.name.toLowerCase();
    return !entry.isDirectory && !lower.startsWith('__macosx/') && (lower.endsWith('.xlsx') || lower.endsWith('.xls'));
  });
  if (workbooks.length > UPLOAD_LIMITS.maxWorkbookEntriesPerZip) throw new Error('ZIP archive contains too many Excel workbooks (maximum 40).');
  let expandedTotal = 0;
  const normalizedNames = new Set<string>();
  for (const entry of workbooks) {
    const normalized = entry.name.split(String.fromCharCode(92)).join('/').normalize('NFC');
    const pathParts = normalized.split('/');
    if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || normalized.includes(String.fromCharCode(0)) || pathParts.some((part) => part === '..' || part === '.')) {
      throw new Error(`Unsafe ZIP entry path: ${entry.name}`);
    }
    const collisionKey = normalized.toLowerCase();
    if (normalizedNames.has(collisionKey)) throw new Error(`Duplicate normalized ZIP workbook path: ${entry.name}`);
    normalizedNames.add(collisionKey);
    const expanded = entry.uncompressedBytes, compressed = entry.compressedBytes;
    if (!Number.isFinite(expanded) || (expanded as number) < 0 || !Number.isFinite(compressed) || (compressed as number) < 0) throw new Error(`ZIP entry has invalid size metadata: ${entry.name}`);
    if ((expanded as number) > UPLOAD_LIMITS.maxZipEntryBytes) throw new Error(`ZIP workbook exceeds the expanded size limit: ${entry.name}`);
    if ((expanded as number) > 1024 * 1024 && (expanded as number) / Math.max(compressed as number, 1) > UPLOAD_LIMITS.maxCompressionRatio) throw new Error(`ZIP workbook has a suspicious compression ratio: ${entry.name}`);
    expandedTotal += expanded as number;
    if (expandedTotal > UPLOAD_LIMITS.maxZipExpandedBytes) throw new Error('ZIP archive exceeds the combined expanded workbook size limit.');
  }
  return workbooks;
};

export const addActualZipExpandedBytes = (currentTotal: number, actualEntryBytes: number): number => {
  if (!Number.isSafeInteger(currentTotal) || currentTotal < 0) throw new Error('Invalid ZIP expanded-size accumulator.');
  if (!Number.isSafeInteger(actualEntryBytes) || actualEntryBytes < 0) throw new Error('ZIP entry has invalid actual expanded size.');
  if (actualEntryBytes > UPLOAD_LIMITS.maxZipEntryBytes) throw new Error('ZIP workbook exceeds the expanded size limit.');
  const nextTotal = currentTotal + actualEntryBytes;
  if (!Number.isSafeInteger(nextTotal) || nextTotal > UPLOAD_LIMITS.maxZipExpandedBytes) {
    throw new Error('ZIP archive exceeds the combined expanded workbook size limit.');
  }
  return nextTotal;
};

import JSZip from 'jszip';
import { parseExcelFile } from './parser';
import { SubmittalRow } from '../types';
import { registerPlatformWorkbookBuffer } from '../analytics/ei/eiLogEngine';
import { UPLOAD_LIMITS, addActualZipExpandedBytes, validateUploadSelection, validateZipEntries } from './uploadLimits';

const isWorkbook = (name: string): boolean => {
  const lower = name.toLowerCase();
  return lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv');
};
const annotateRows = (rows: SubmittalRow[], fileName: string): SubmittalRow[] => {
  for (const row of rows) {
    if (!row.sourceWorkbookName) row.sourceWorkbookName = fileName;
    if (!row.sourceFileName) row.sourceFileName = fileName;
    if (!row.registerIdentity) row.registerIdentity = row.documentType || 'UNCLASSIFIED';
  }
  return rows;
};
const parseWorkbookFile = async (file: File): Promise<SubmittalRow[]> => {
  const rawBuf = await file.arrayBuffer();
  try { registerPlatformWorkbookBuffer(rawBuf, file.name); } catch { /* optional cache */ }
  return annotateRows(await parseExcelFile(file), file.name);
};
const parseZipFile = async (file: File): Promise<SubmittalRow[]> => {
  const contents = await new JSZip().loadAsync(file);
  const allEntries = Object.entries(contents.files);
  const entries = validateZipEntries(allEntries.map(([name, entry]) => {
    const metadata = (entry as unknown as { _data?: { compressedSize?: number; uncompressedSize?: number } })._data;
    return { name, isDirectory: entry.dir, compressedBytes: metadata?.compressedSize, uncompressedBytes: metadata?.uncompressedSize };
  }));
  const parsed: SubmittalRow[] = [];
  let actualExpandedBytes = 0;
  for (const entry of entries) {
    const zipEntry = contents.files[entry.name];
    if (!zipEntry) continue;
    const blob = await zipEntry.async('blob');
    actualExpandedBytes = addActualZipExpandedBytes(actualExpandedBytes, blob.size);
    const extracted = new File([blob], entry.name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    parsed.push(...await parseWorkbookFile(extracted));
  }
  return parsed;
};
export const processMultiUpload = async (files: FileList | File[]): Promise<SubmittalRow[]> => {
  const selected = Array.from(files);
  validateUploadSelection(selected);
  const allParsed: SubmittalRow[] = [];
  for (const file of selected) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.zip')) allParsed.push(...await parseZipFile(file));
    else if (isWorkbook(lower)) allParsed.push(...await parseWorkbookFile(file));
  }
  return allParsed;
};

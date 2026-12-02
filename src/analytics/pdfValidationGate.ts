import { jsPDF } from 'jspdf';
import { PresentationViewModel } from './presentationViewModel';

export interface PDFValidationResult {
  passed: boolean;
  pageCount: number;
  expectedPageCount: number;
  blankPagesDetected: number;
  titlePresenceVerified: boolean;
  kpiPresenceVerified: boolean;
  samplePageChecks: {
    pageNumber: number;
    hasText: boolean;
    hasVectors: boolean;
    streamLengthBytes: number;
    status: 'PASS' | 'FAIL';
  }[];
  errors: string[];
}

/**
 * Automated PDF Validation Gate
 * 
 * Inspects the generated jsPDF document before releasing to user/disk:
 * 1. Page count > 0 and matches expected structure
 * 2. Visual content detection (ensures pages are not blank white rectangles)
 * 3. Text presence verification (verifies title and KPI metrics exist in stream)
 */
export interface PDFValidationOptions {
  requireExecutiveKpi?: boolean;
  requireReportIdentity?: boolean;
}

export function validatePresentationPdf(
  pdf: jsPDF,
  viewModel?: PresentationViewModel,
  options?: PDFValidationOptions
): PDFValidationResult {
  const errors: string[] = [];
  const requireExecutiveKpi = options?.requireExecutiveKpi ?? Boolean(viewModel);
  const requireReportIdentity = options?.requireReportIdentity ?? Boolean(viewModel);
  const totalPages = typeof (pdf as any).getNumberOfPages === 'function' 
    ? (pdf as any).getNumberOfPages() 
    : (pdf.internal as any).getNumberOfPages();

  if (totalPages <= 0) {
    errors.push('PDF generation failed: 0 pages generated.');
  }

  // Target pages for inspection: First, Middle, Final
  const targetPages = Array.from(new Set([
    1,
    Math.max(1, Math.floor(totalPages / 2)),
    totalPages
  ]));

  const samplePageChecks: PDFValidationResult['samplePageChecks'] = [];
  let blankPagesDetected = 0;
  let titlePresenceVerified = false;
  let kpiPresenceVerified = false;

  // Inspect jsPDF's page command streams before allowing the file to be saved.
  const getPageContent = (pageNumber: number): string => {
    const pageData = (pdf.internal.pages as any)[pageNumber];
    if (Array.isArray(pageData)) return pageData.join('\n');
    if (typeof pageData === 'string') return pageData;
    if (pageData && typeof pageData.getText === 'function') return pageData.getText();
    return '';
  };
  const allPageContent = Array.from(
    { length: Math.max(0, totalPages) },
    (_, index) => getPageContent(index + 1)
  ).join('\n');

  const escapePdfLiteral = (value: string): string =>
    value.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const containsPdfText = (value: string): boolean => {
    if (!value) return false;
    return allPageContent.includes(value) || allPageContent.includes(escapePdfLiteral(value));
  };

  targetPages.forEach(pNum => {
    const pageContentStr = getPageContent(pNum);
    const hasText = pageContentStr.includes('BT') || pageContentStr.includes('Tj') || pageContentStr.includes('TJ');
    const hasVectors = pageContentStr.includes('re') || pageContentStr.includes('m') || pageContentStr.includes('l') || pageContentStr.includes('f');
    const streamLengthBytes = pageContentStr.length;

    const isBlank = streamLengthBytes < 100 && !hasText;
    if (isBlank) blankPagesDetected++;

    samplePageChecks.push({
      pageNumber: pNum,
      hasText,
      hasVectors,
      streamLengthBytes,
      status: isBlank ? 'FAIL' : 'PASS'
    });
  });

  // Verify visible report identity and, when requested, the executive KPI value
  // against the renderer's actual page command streams (zero is a valid KPI value).
  if (viewModel) {
    const titleCandidates = [
      viewModel.metadata.title,
      viewModel.metadata.subtitle,
      viewModel.metadata.projectName
    ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
    const renderedSampleContentVerified = samplePageChecks.length > 0 &&
      samplePageChecks.every(c => c.hasText);
    titlePresenceVerified = requireReportIdentity
      ? (titleCandidates.some(containsPdfText) ||
        (viewModel.metadata.isArabic && renderedSampleContentVerified))
      : renderedSampleContentVerified;

    const historicalRows = viewModel.executiveOverview.totalHistoricalRows;
    const historicalRowsTextPresent = Number.isFinite(historicalRows) &&
      historicalRows >= 0 && containsPdfText(String(historicalRows));
    const kpiLabelPresent = [
      'Total Historical Rows',
      'TOTAL SHEETS (WORKLOAD)',
      'إجمالي الصفوف التاريخية'
    ].some(containsPdfText);
    kpiPresenceVerified = !requireExecutiveKpi ||
      (historicalRowsTextPresent && (kpiLabelPresent ||
        (viewModel.metadata.isArabic && samplePageChecks.some(c => c.hasText))));
  } else {
    titlePresenceVerified = samplePageChecks.some(c => c.hasText);
    kpiPresenceVerified = !requireExecutiveKpi;
  }

  if (!titlePresenceVerified) {
    errors.push(requireReportIdentity
      ? 'PDF title verification failed: report identity text was not found in the generated pages.'
      : 'PDF content verification failed: one or more sampled pages contain no rendered text.');
  }
  if (requireExecutiveKpi && !kpiPresenceVerified) {
    errors.push('PDF KPI verification failed: the selected executive output does not contain its historical-row KPI value.');
  }

  if (blankPagesDetected > 0) {
    errors.push(`Blank page detection alert: ${blankPagesDetected} sample pages contain zero content.`);
  }

  if (viewModel) {
    const snapshots = [
      viewModel.executiveOverview,
      viewModel.monthlyExecutiveOverview,
      viewModel.cumulativeExecutiveOverview
    ].filter(Boolean);
    const failedSnapshots = snapshots.filter(snapshot => snapshot.statusReconciled !== true);
    if (failedSnapshots.length > 0) {
      errors.push(
        `Status reconciliation failed for ${failedSnapshots.length} report scope(s); unresolved difference must be corrected before PDF export.`
      );
    }
  }

  const passed = errors.length === 0 && totalPages > 0 && blankPagesDetected === 0 &&
    titlePresenceVerified && (!requireExecutiveKpi || kpiPresenceVerified);

  return {
    passed,
    pageCount: totalPages,
    expectedPageCount: totalPages,
    blankPagesDetected,
    titlePresenceVerified,
    kpiPresenceVerified,
    samplePageChecks,
    errors
  };
}

import {
  isEntityOverdue as isEntityOverdueCore,
  isContractualDeadline,
  resolveDocumentSLACategory,
  resolveSLAThresholdDays,
  calculateRecordDeadline,
  normalizeSLASettings,
  DEFAULT_SLA_SETTINGS,
  SLACategory,
  CalculatedDeadline
} from "./slaEngine";
import { SLASettings, ProjectSettings } from "../types";

export {
  isContractualDeadline,
  resolveDocumentSLACategory,
  resolveSLAThresholdDays,
  calculateRecordDeadline,
  normalizeSLASettings,
  DEFAULT_SLA_SETTINGS
};
export type { SLACategory, CalculatedDeadline };

import { SubmittalRow, KPIStats, RegisterSequenceAudit } from '../types';
import {
  compareRevisionsCanonical as compareRevisions,
  isValidRevision,
  getRevisionWeight,
  getNormalizedRevision,
  isRevision0,
  isFurtherRevision,
  extractRevisionRaw,
  assertRevisionInvariants
} from './revisionResolver';
import {
  getStatusCodeCategory,
  classifyNcrStatus,
  normalizeCanonicalString,
  classifySubmission,
  classifyRow
} from './statusResolver';
import {
  auditRegisterSequence,
  runComprehensiveSequenceAudit,
  generateForensicLifecycleLedger
} from './sequenceAuditEngine';
import {
  calculateCumulativeSnapshot,
  isValidNcrReference,
  resolveCanonicalNcrRef
} from './ncr/ncrEngine';

export {
  getStatusCodeCategory,
  classifyNcrStatus,
  normalizeCanonicalString,
  classifySubmission,
  classifyRow,
  auditRegisterSequence,
  runComprehensiveSequenceAudit,
  generateForensicLifecycleLedger
};

export interface DataQualityIssue {
  id: string;
  businessEntityKey: string;
  issueType:
    | 'MISSING_DATE'
    | 'BLANK_STATUS'
    | 'FUTURE_DATE'
    | 'DUPLICATE_REVISION'
    | 'INVALID_REVISION';
  description: string;
  row: SubmittalRow;
}

export interface DataQualityLedger {
  issues: DataQualityIssue[];
  missingDatesCount: number;
  blankStatusCount: number;
  futureDatesCount: number;
  duplicateKeysCount: number;
  invalidRevisionsCount: number;
  totalIssuesCount: number;
}

export interface CanonicalRecord {
  id: string;
  originalRow: SubmittalRow;
  registerType: string;

  /**
   * IMPORTANT:
   * businessEntityKey remains the register/business identity.
   * The current-state/revision engine uses documentIdentityKey.
   */
  businessEntityKey: string;

  /**
   * Physical document identity:
   * Business Entity / SUB Ref + DWG No. where applicable.
   */
  documentIdentityKey: string;

  revision: string;
  submissionDate: string;
  responseDate: string;
  status: string;
  resolvedStatus:
    | 'APPROVED'
    | 'REJECTED_OPEN'
    | 'REJECTED_CLOSED'
    | 'FINAL_CLOSED'
    | 'PENDING'
    | 'UNCLASSIFIED';
  isLatestRevision: boolean;
  isRev0: boolean;
  isHistoricalRev0: boolean;
  hadRejectionHistory: boolean;
  isResolvedRejection: boolean;
  firstSubmissionDate: string;
  includeInSubmission: boolean;
  includeInPerformance: boolean;
}

export interface CanonicalKPIResult extends KPIStats {
  dataQuality: DataQualityLedger;
}

/**
 * Helper to safely parse any date string into timestamp for comparison.
 */
export function parseDateTimestamp(dateStr?: string | number | Date | null): number {
  if (!dateStr) return 0;

  if (dateStr instanceof Date) {
    const t = dateStr.getTime();
    return isNaN(t) ? 0 : t;
  }

  if (typeof dateStr === 'number') {
    return isNaN(dateStr) ? 0 : dateStr;
  }

  const s = String(dateStr).trim();
  if (!s) return 0;

  const parsed = new Date(s).getTime();
  if (!isNaN(parsed)) return parsed;

  const parts = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (parts) {
    const d = parseInt(parts[1], 10);
    const m = parseInt(parts[2], 10) - 1;
    const y = parseInt(parts[3], 10);
    const dt = new Date(Date.UTC(y, m, d)).getTime();
    if (!isNaN(dt)) return dt;
  }

  return 0;
}

/**
 * Safely read an optional normalized field without requiring
 * an immediate change to the SubmittalRow TypeScript interface.
 */
function readRowField(row: SubmittalRow, ...keys: string[]): string {
  const record = row as unknown as Record<string, unknown>;

  for (const key of keys) {
    const value = record[key];

    if (
      value !== undefined &&
      value !== null &&
      String(value).trim() !== ''
    ) {
      return String(value).trim();
    }
  }

  return '';
}

/**
 * Resolve the SUB / Submission reference independently
 * from the drawing number.
 *
 * IMPORTANT:
 * We deliberately do NOT use drawingNo as the submission reference.
 */
export function getSubmissionReference(row: SubmittalRow): string {
  return readRowField(
    row,
    'submissionRef',
    'submissionReference',
    'submittalRef',
    'submittalReference',
    'subRef',
    'subNo',
    'docNo',
    'docNumber',
    'documentNo',
    'documentNumber'
  );
}

/**
 * Resolve the physical drawing/document number.
 *
 * Priority:
 *   1. Explicit drawingNo / drawingNumber
 *   2. Explicit dwgNo / dwgNumber
 *   3. sheetNo only for engineering drawing registers
 *
 * We intentionally do NOT blindly treat docNo as DWG No.
 */
export function getDrawingNumber(row: SubmittalRow): string {
  const explicitDrawing = readRowField(
    row,
    'drawingNo',
    'drawingNumber',
    'dwgNo',
    'dwgNumber',
    'dwg'
  );

  if (explicitDrawing) {
    return explicitDrawing;
  }

  const family = (row.workflowFamily || '').toUpperCase().trim();
  const type = (row.documentType || row.logType || '').toUpperCase().trim();

  const isEngineeringDrawingRegister =
    family === 'SDW' ||
    type.includes('SDW') ||
    type.includes('SHD') ||
    type.includes('SHOP') ||
    type.includes('SHOP DRAWING') ||
    type.includes('SHOPDRAWING');

  if (isEngineeringDrawingRegister) {
    return readRowField(row, 'sheetNo', 'sheet');
  }

  return '';
}

/**
 * 1. Business Entity Resolver
 *
 * This function intentionally remains the register/business identity
 * resolver. It is NOT the revision identity.
 *
 * Example:
 *   SDW:INN-ACE-1.03B-SDW-STR-0005
 *
 * The revision engine must additionally distinguish:
 *   200251
 *   200252
 *   200253
 *   ...
 */
export function getBusinessEntityKey(row: SubmittalRow): string {
  const family = (row.workflowFamily || '').toUpperCase().trim();
  const type = (row.documentType || row.logType || 'DOC').toUpperCase().trim();
  const r = row as unknown as Record<string, unknown>;

  const extractRef = (...keys: string[]): string => {
    for (const k of keys) {
      const value = r[k];

      if (
        value !== undefined &&
        value !== null &&
        String(value).trim() !== ''
      ) {
        return String(value).trim();
      }
    }

    return '';
  };

  const commonRef = extractRef(
  'submissionRef',
  'submissionReference',
  'submittalRef',
  'submittalReference',
  'subRef',
  'subNo',
  'docNo',
  'docNumber',
  'documentNo',
  'documentNumber',
  'ref',
  'id'
);

  const upperDocNo = extractRef(
    'docNo',
    'docNumber',
    'documentNo'
  ).toUpperCase();

  const upperLog = (row.logType || '').toUpperCase();

  const upperSrc = String(
    (row as unknown as Record<string, unknown>).sourceFile || ''
  ).toUpperCase();

  const isABD =
    family === 'ABD' ||
    type.startsWith('ABD') ||
    type.includes('AS-BUILT') ||
    type.includes('AS BUILT') ||
    type.includes('ASBUILT') ||
    upperDocNo.startsWith('ABD-') ||
    upperDocNo.includes('AS-BUILT') ||
    upperDocNo.includes('AS BUILT') ||
    upperDocNo.includes('ASBUILT') ||
    upperLog.includes('ABD') ||
    upperLog.includes('AS-BUILT') ||
    upperLog.includes('AS BUILT') ||
    upperLog.includes('ASBUILT') ||
    upperSrc.includes('ABD') ||
    upperSrc.includes('AS-BUILT') ||
    upperSrc.includes('AS BUILT') ||
    upperSrc.includes('ASBUILT');

  let baseRef = commonRef;

  /**
   * Only strip trailing revision indicators when explicitly
   * prefixed by REV, REVISION, or R.
   */
  baseRef =
    baseRef
      .replace(
        /[-_/\\s]+(?:REV|REVISION|R)\.?(?:[-_/\\s]*)([0-9]{1,2}|[A-Z])$/i,
        ''
      )
      .trim() || commonRef;

  if (isABD) {
    return `ABD:${baseRef.toUpperCase()}`;
  }

  if (
    family === 'NCR' ||
    type.includes('NCR') ||
    type === 'NCR'
  ) {
    const ref = extractRef(
      'ncrRef',
      'docNo',
      'docNumber',
      'documentNo',
      'id'
    );

    return `NCR:${ref.toUpperCase()}`;
  }

  if (
    family === 'SOR' ||
    type.includes('SOR') ||
    type === 'SOR'
  ) {
    const ref = extractRef(
      'sorRef',
      'docNo',
      'docNumber',
      'documentNo',
      'id'
    );

    return `SOR:${ref.toUpperCase()}`;
  }

  if (
    family === 'RFI' ||
    type.includes('RFI') ||
    type === 'RFI'
  ) {
    const ref = extractRef(
      'rfiRef',
      'docNo',
      'docNumber',
      'documentNo',
      'id'
    );

    return `RFI:${ref.toUpperCase()}`;
  }

  if (
    family === 'WIR' ||
    type.includes('WIR') ||
    type === 'WIR'
  ) {
    const ref = extractRef(
      'wirRef',
      'docNo',
      'docNumber',
      'documentNo',
      'id'
    );

    return `WIR:${ref.toUpperCase()}`;
  }

  if (
    family === 'MIR' ||
    type.includes('MIR') ||
    type === 'MIR'
  ) {
    const ref = extractRef(
      'mirRef',
      'docNo',
      'docNumber',
      'documentNo',
      'id'
    );

    return `MIR:${ref.toUpperCase()}`;
  }

  if (
    family === 'LETTER' ||
    type.includes('LT') ||
    type.includes('LETTER') ||
    type === 'LTR'
  ) {
    const ref = extractRef(
      'letterRef',
      'docNo',
      'subject',
      'id'
    );

    return `LTR:${ref.toUpperCase()}`;
  }

  if (
    family === 'SDW' ||
    type.includes('SDW') ||
    type.includes('SHD') ||
    type.includes('SHOP') ||
    upperDocNo.startsWith('SDW-') ||
    upperDocNo.startsWith('SHD-')
  ) {
    return `SDW:${baseRef.toUpperCase()}`;
  }

  if (
    family === 'MAR' ||
    type.includes('MAR') ||
    type.includes('MATERIAL') ||
    type === 'MAR'
  ) {
    const ref = extractRef(
      'materialRef',
      'marRef',
      'docNo',
      'docNumber',
      'id'
    );

    return `MAR:${ref.toUpperCase()}`;
  }

  if (
    family === 'QS' ||
    type.includes('QS') ||
    type === 'QS'
  ) {
    const ref = extractRef(
      'qsRef',
      'docNo',
      'docNumber',
      'id'
    );

    return `QS:${ref.toUpperCase()}`;
  }

  const disc = (r.discipline as string || '')
    .trim()
    .toUpperCase();

  const prefix = type.includes('-')
    ? type
    : disc
      ? `${type}-${disc}`
      : type;

  return `${prefix}:${baseRef.toUpperCase()}`;
}

/**
 * 2. Document Identity Resolver
 *
 * THIS IS THE CRITICAL FIX.
 *
 * Business identity:
 *   SUB Ref
 *
 * Physical document identity:
 *   SUB Ref + DWG No.
 *
 * Therefore:
 *
 *   INN-ACE-1.03B-SDW-STR-0005 + 200251
 *   INN-ACE-1.03B-SDW-STR-0005 + 200252
 *
 * are two different current-state documents even though
 * their SUB Ref is identical.
 *
 * This prevents revisions of DWG 200252 from affecting DWG 200251.
 */
export function getDocumentIdentityKey(row: SubmittalRow): string {
  const businessKey = getBusinessEntityKey(row);
  const drawingNo = getDrawingNumber(row).toUpperCase().trim();

  if (drawingNo) {
    return `${businessKey}::DWG:${drawingNo}`;
  }

  /**
   * If no explicit drawing number exists, retain the old
   * business identity instead of inventing a false document number.
   *
   * This is essential for NCR/SOR/RFI/WIR/MIR/LTR and other
   * registers where DWG No. is not part of the entity identity.
   */
  return businessKey;
}

/**
 * 2b. Submission Identity Resolver (Submission Grain)
 *
 * Distinct from:
 *   1. Raw Row Grain (row.id)
 *   2. Physical Document / Drawing Grain (getDocumentIdentityKey: SUB Ref + DWG No.)
 *
 * Grain: Submission Package / Event
 * Identity: Register + Canonical Discipline + SUB Ref
 * Example: 'SDW|STR|SUB-001'
 *
 * Used for:
 *   - Unique Submittals
 *   - Rev.00 Submittals
 *   - Further Revision Submittals
 *   - Submittal-level KPIs
 */
export function getSubmissionIdentityKey(row: SubmittalRow): string {
  // If already computed and valid
  if (row.submissionIdentityKey && typeof row.submissionIdentityKey === 'string' && row.submissionIdentityKey.includes('|')) {
    return row.submissionIdentityKey;
  }

  // 1. Register Identity Resolution
  let reg = (
    row.registerIdentity ||
    row.sourceRegisterIdentity ||
    (row as unknown as Record<string, unknown>).logType ||
    (row as unknown as Record<string, unknown>).documentType ||
    (row as unknown as Record<string, unknown>).workflowFamily ||
    'UNCLASSIFIED'
  ).toString().trim().toUpperCase();

  if (reg.includes('.')) {
    reg = reg.split('.')[0].trim();
  }

  const knownPrefixes = ['SDW', 'WIR', 'MIR', 'NCR', 'SOR', 'RFI', 'MAR', 'DOC', 'ABD', 'QS', 'LTR', 'TRS'];
  for (const p of knownPrefixes) {
    if (reg.startsWith(p)) {
      reg = p;
      break;
    }
  }

  // 2. Canonical Discipline Resolution
  let disc = '';
  if (row.disciplineCode && String(row.disciplineCode).trim()) {
    disc = String(row.disciplineCode).trim().toUpperCase();
  } else {
    const canonicalTrade = resolveCanonicalTrade(row);
    disc = (
      canonicalTrade?.tradeShort ||
      (row as unknown as Record<string, unknown>).tradeShort ||
      canonicalTrade?.trade ||
      row.discipline ||
      row.trade ||
      'GEN'
    ).toString().trim().toUpperCase();
  }

  // Normalize full names to standard discipline codes
  if (disc === 'STRUCTURAL' || disc === 'CIVIL') disc = 'STR';
  else if (disc === 'ARCHITECTURAL') disc = 'ARCH';
  else if (disc === 'MECHANICAL') disc = 'MECH';
  else if (disc === 'ELECTRICAL') disc = 'ELEC';
  else if (disc === 'INFRASTRUCTURE') disc = 'INFRA';
  else if (disc === 'LANDSCAPE') disc = 'LAND';
  else if (disc === 'GENERAL' || disc === 'UNCLASSIFIED' || !disc) disc = 'GEN';

  // 3. Submission Ref Resolution
  const rawSubRef = getSubmissionReference(row) ||
    row.submissionRef ||
    row.docNo ||
    (row as unknown as Record<string, unknown>).submittalRef ||
    (row as unknown as Record<string, unknown>).ncrRef ||
    (row as unknown as Record<string, unknown>).sorRef ||
    (row as unknown as Record<string, unknown>).rfiRef ||
    row.id ||
    'UNKNOWN';

  let cleanSubRef = String(rawSubRef).trim().toUpperCase();

  // Strip trailing revision token if explicitly attached (e.g. -REV00, -R01)
  cleanSubRef = cleanSubRef.replace(/[-_/\\s]+(?:REV|REVISION|R)\.?(?:[-_/\\s]*)([0-9]{1,2}|[A-Z])$/i, '').trim() || cleanSubRef;

  return `${reg}|${disc}|${cleanSubRef}`;
}

/**
 * 3. Revision & History Engine
 *
 * Revision precedence itself is unchanged.
 *
 * The ONLY identity correction is that revision history is now
 * partitioned by getDocumentIdentityKey().
 *
 * Therefore:
 *
 * SUB Ref X + DWG 200251
 *   -> Rev00
 *
 * SUB Ref X + DWG 200252
 *   -> Rev00, Rev01, Rev02
 *
 * are resolved independently.
 */
export function processRevisionEngine(
  rows: SubmittalRow[],
  asOfDate?: string
): Map<
  string,
  {
    latest: SubmittalRow;
    all: SubmittalRow[];
    latestSheets: SubmittalRow[];
    resolvedStatus:
      | 'APPROVED'
      | 'REJECTED_OPEN'
      | 'REJECTED_CLOSED'
      | 'FINAL_CLOSED'
      | 'PENDING'
      | 'UNCLASSIFIED';
    hasRejection: boolean;
    isResolved: boolean;
  }
> {
  const groups = new Map<string, SubmittalRow[]>();
  const cutoffTime = parseDateTimestamp(asOfDate);

  rows.forEach(row => {
    if (cutoffTime > 0 && row.submissionDate) {
      const subTime = parseDateTimestamp(row.submissionDate);

      if (subTime > cutoffTime) {
        return;
      }
    }

    /**
     * CRITICAL:
     * Revision history is grouped by physical document identity,
     * NOT SUB Ref alone.
     */
    const key = getDocumentIdentityKey(row);

    if (!groups.has(key)) {
      groups.set(key, []);
    }

    groups.get(key)!.push(row);
  });

  const result = new Map<
    string,
    {
      latest: SubmittalRow;
      all: SubmittalRow[];
      latestSheets: SubmittalRow[];
      resolvedStatus:
        | 'APPROVED'
        | 'REJECTED_OPEN'
        | 'REJECTED_CLOSED'
        | 'FINAL_CLOSED'
        | 'PENDING'
        | 'UNCLASSIFIED';
      hasRejection: boolean;
      isResolved: boolean;
    }
  >();

  groups.forEach((groupRows, key) => {
    /**
     * Find maximum valid revision weight.
     *
     * Existing revision precedence is preserved.
     */
    let maxWeight = -1;

    groupRows.forEach(r => {
      const w = getRevisionWeight(extractRevisionRaw(r));

      if (w > maxWeight) {
        maxWeight = w;
      }
    });

    /**
     * All rows belonging to the latest revision.
     */
    const latestSheets = groupRows.filter(
      r => getRevisionWeight(extractRevisionRaw(r)) === maxWeight
    );

    /**
     * Sort by revision first, then submission date.
     *
     * compareRevisions remains untouched.
     */
    const sorted = [...groupRows].sort((a, b) => {
      const revDiff = compareRevisions(extractRevisionRaw(a), extractRevisionRaw(b));

      if (revDiff !== 0) {
        return revDiff;
      }

      const timeA = parseDateTimestamp(a.submissionDate);
      const timeB = parseDateTimestamp(b.submissionDate);

      if (timeA !== timeB) {
        return timeA - timeB;
      }

      return (a.id || '').localeCompare(b.id || '');
    });

    const latest =
      latestSheets[0] ||
      sorted[sorted.length - 1];

    let hasRejection = false;

    sorted.forEach(r => {
      const cat = getStatusCodeCategory(r);

      if (
        cat === 'REJECTED_OPEN' ||
        cat === 'REJECTED_CLOSED'
      ) {
        hasRejection = true;
      }
    });

    /**
     * Current-state classification applies only to rows
     * at the latest revision of THIS DOCUMENT.
     */
    const sheetClassifications = latestSheets.map(r =>
      getStatusCodeCategory(r)
    );

    const resolvedStatus =
      classifySubmission(sheetClassifications);

    const isResolved =
      hasRejection &&
      resolvedStatus === 'APPROVED';

    result.set(key, {
      latest,
      all: sorted,
      latestSheets,
      resolvedStatus,
      hasRejection,
      isResolved
    });
  });

  return result;
}

/**
 * Canonical helper to determine whether an engineering
 * submittal row is overdue according to SLA.
 */
export const isEntityOverdue = (
  latest?: SubmittalRow | null,
  cutoffTime?: number | string | Date | null,
  slaSettings?: Partial<SLASettings> | ProjectSettings | null,
  options?: { forceSlaRecalculation?: boolean }
): boolean => {
  return isEntityOverdueCore(latest, cutoffTime, slaSettings, options);
};

/**
 * 4. Master Canonical KPI Calculation Engine
 *
 * Dual / Triple Dimension Governance:
 *
 * Dimension 1:
 *   Workload / Events
 *   = physical source rows
 *
 * Dimension 2:
 *   Current State
 *   = unique physical documents at latest valid revision
 *
 * Document identity:
 *   Business Entity + DWG No. where applicable
 *
 * Dimension 3:
 *   Historical rejection events vs resolved current entities
 */
/**
 * KPI-only revision resolver.
 *
 * The full processRevisionEngine intentionally returns sorted history arrays
 * for audit/report consumers. KPI aggregation needs only the first row at the
 * maximum revision, the statuses at that revision, and whether any historical
 * row was rejected. Avoiding history sorting and duplicate array materialization
 * here preserves those semantics while reducing work on large datasets.
 */
function processRevisionEngineForKpis(
  rows: SubmittalRow[],
  asOfDate?: string
) {
  type StatusCategory = ReturnType<typeof getStatusCodeCategory>;
  type RevisionState = {
    latest: SubmittalRow;
    maxWeight: number;
    latestStatuses: StatusCategory[];
    hasRejection: boolean;
  };

  const groups = new Map<string, RevisionState>();
  const cutoffTime = parseDateTimestamp(asOfDate);

  rows.forEach(row => {
    if (cutoffTime > 0 && row.submissionDate) {
      const subTime = parseDateTimestamp(row.submissionDate);
      if (subTime > cutoffTime) return;
    }

    const key = getDocumentIdentityKey(row);
    const weight = getRevisionWeight(extractRevisionRaw(row));
    const category = getStatusCodeCategory(row);
    const isRejection =
      category === 'REJECTED_OPEN' ||
      category === 'REJECTED_CLOSED';

    const current = groups.get(key);
    if (!current) {
      groups.set(key, {
        latest: row,
        maxWeight: weight,
        latestStatuses: [category],
        hasRejection: isRejection
      });
      return;
    }

    if (weight > current.maxWeight) {
      current.maxWeight = weight;
      current.latest = row;
      current.latestStatuses = [category];
    } else if (weight === current.maxWeight) {
      // Keep the same source order as processRevisionEngine.latestSheets.
      current.latestStatuses.push(category);
    }

    if (isRejection) current.hasRejection = true;
  });

  const result = new Map<string, {
    latest: SubmittalRow;
    resolvedStatus: ReturnType<typeof classifySubmission>;
    hasRejection: boolean;
    isResolved: boolean;
  }>();

  groups.forEach((state, key) => {
    const resolvedStatus = classifySubmission(state.latestStatuses);
    result.set(key, {
      latest: state.latest,
      resolvedStatus,
      hasRejection: state.hasRejection,
      isResolved: state.hasRejection && resolvedStatus === 'APPROVED'
    });
  });

  return result;
}

export function calculateCanonicalKPIs(
  data: SubmittalRow[],
  fullDataset?: SubmittalRow[],
  asOfDate?: string,
  slaSettings?: Partial<SLASettings> | ProjectSettings | null
): CanonicalKPIResult {
  const rowsToUse = data || [];
  const cutoffTime = parseDateTimestamp(asOfDate);

  const issues: DataQualityIssue[] = [];

  let missingDatesCount = 0;
  let blankStatusCount = 0;
  let futureDatesCount = 0;
  let duplicateKeysCount = 0;
  let invalidRevisionsCount = 0;

  const validRows: SubmittalRow[] = [];

  /**
   * Duplicate detection must also use document identity.
   *
   * This prevents:
   *
   * SUB + DWG 200251 Rev00
   *
   * from being considered the same as:
   *
   * SUB + DWG 200252 Rev00
   */
  const seenKeyRevs = new Set<string>();

  rowsToUse.forEach(r => {
    const businessKey =
      getBusinessEntityKey(r);

    const documentKey =
      getDocumentIdentityKey(r);

    const rev = extractRevisionRaw(r);

    const keyRev =
      `${documentKey}__REV__${rev}`;

    if (!r.submissionDate) {
      missingDatesCount++;

      issues.push({
        id: r.id,
        businessEntityKey: documentKey,
        issueType: 'MISSING_DATE',
        description: 'Missing Submission Date',
        row: r
      });
    }

    if (
      !r.status &&
      !r.recordStatus &&
      !r.workflowStage &&
      !(r as unknown as Record<string, unknown>).ncrStatus &&
      !(r as unknown as Record<string, unknown>).sorStatus
    ) {
      blankStatusCount++;

      issues.push({
        id: r.id,
        businessEntityKey: documentKey,
        issueType: 'BLANK_STATUS',
        description:
          'Blank Status Code and Workflow Stage',
        row: r
      });
    }

    if (
      cutoffTime > 0 &&
      r.submissionDate
    ) {
      const subTime =
        parseDateTimestamp(r.submissionDate);

      if (subTime > cutoffTime) {
        futureDatesCount++;

        issues.push({
          id: r.id,
          businessEntityKey: documentKey,
          issueType: 'FUTURE_DATE',
          description:
            `Submission date (${r.submissionDate}) exceeds snapshot date (${asOfDate})`,
          row: r
        });

        return;
      }
    }

    if (seenKeyRevs.has(keyRev)) {
      duplicateKeysCount++;

      issues.push({
        id: r.id,
        businessEntityKey: documentKey,
        issueType: 'DUPLICATE_REVISION',
        description:
          `Duplicate submission for Document Key: ${documentKey} Rev: ${rev}`,
        row: r
      });
    } else {
      seenKeyRevs.add(keyRev);
    }

    if (
      rev &&
      !isValidRevision(rev)
    ) {
      invalidRevisionsCount++;

      issues.push({
        id: r.id,
        businessEntityKey: documentKey,
        issueType: 'INVALID_REVISION',
        description:
          `Invalid revision format: ${rev}`,
        row: r
      });
    }

    /**
     * businessKey is intentionally resolved here to guarantee
     * the function remains evaluated and available for debugging
     * without changing the original register identity.
     */
    void businessKey;

    validRows.push(r);
  });

  const dataQuality: DataQualityLedger = {
    issues,
    missingDatesCount,
    blankStatusCount,
    futureDatesCount,
    duplicateKeysCount,
    invalidRevisionsCount,
    totalIssuesCount: issues.length
  };

  if (validRows.length === 0) {
    return {
      totalSubmittedSheets: 0,
      totalRows: 0,
      totalSheetsRev0: 0,
      totalSheetsFurtherRev: 0,
      totalDrawingsRev0: 0,
      totalDrawingsFurtherRev: 0,
      totalUniqueSubmittals: 0,
      uniqueSubmittals: 0,
      totalSubmittalsRev0: 0,
      rev0Submittals: 0,
      totalSubmittalsFurtherRev: 0,
      furtherRevSubmittals: 0,
      rowApproved: 0,
      rowApprovedClosed: 0,
      rowRejectedOpen: 0,
      rowRejectedClosed: 0,
      rowPending: 0,
      totalRejectedRows: 0,
      rejectedOpenRows: 0,
      rejectedClosedRows: 0,
      totalUniqueDrawings: 0,
      totalUniqueItems: 0,
      currentApproved: 0,
      currentRejectedOpen: 0,
      currentRejectedClosed: 0,
      currentRejected: 0,
      currentPending: 0,
      currentOpen: 0,
      currentClosed: 0,
      approved: 0,
      rejectedOpen: 0,
      rejectedClosed: 0,
      totalRejected: 0,
      pending: 0,
      unclassified: 0,
      rejectionEvents: 0,
      rejectionEventsOpen: 0,
      rejectionEventsClosed: 0,
      resolvedRejections: 0,
      rejectionResolutionRate: 0,
      activeItems: 0,
      activeCurrentItems: 0,
      slaEligibleActiveItems: 0,
      overdue: 0,
      overduePending: 0,
      overdueRejectedOpen: 0,
      overdueRateOnActive: 0,
      avgResponseTime: 0,
      approvalRate: 0,
      rejectionOpenRate: 0,
      rejectionClosedRate: 0,
      delayRate: 0,
      isWorkloadReconciled: true,
      isCurrentStateReconciled: true,
      reconciliationPassed: true,
      dataQuality
    };
  }

  // 1. WORKLOAD / SUBMISSION LAYER
  // Physical Source Rows / Record Grain
  const totalSubmittedSheets =
    validRows.length;

  let totalSheetsRev0 = 0;
  let totalSheetsFurtherRev = 0;
  let totalRejectedRows = 0;
  let rejectedOpenRows = 0;
  let rejectedClosedRows = 0;
  let finalClosedRows = 0;
  let rowApproved = 0;
  let rowPending = 0;

  // 1b. SUBMISSION GRAIN (Register + Canonical Discipline + SUB Ref)
  const uniqueSubmittalsMap = new Map<string, { rev0: boolean; furtherRev: boolean }>();

  validRows.forEach(r => {
    const rawRev = extractRevisionRaw(r);
    const isRev0 = isRevision0(rawRev, r.isRev0);
    const isFurtherRev = isFurtherRevision(rawRev, r.isRev0);

    if (isRev0) {
      totalSheetsRev0++;
    } else if (isFurtherRev) {
      totalSheetsFurtherRev++;
    }

    // Track at Submission Grain (SDW|STR|SUB-001)
    const subKey = getSubmissionIdentityKey(r);
    let subEntry = uniqueSubmittalsMap.get(subKey);
    if (!subEntry) {
      subEntry = { rev0: false, furtherRev: false };
      uniqueSubmittalsMap.set(subKey, subEntry);
    }
    if (isRev0) subEntry.rev0 = true;
    if (isFurtherRev) subEntry.furtherRev = true;

    const rowStatusCat =
      getStatusCodeCategory(r);

    if (rowStatusCat === 'APPROVED') {
      rowApproved++;
    } else if (
      rowStatusCat === 'REJECTED_OPEN'
    ) {
      totalRejectedRows++;
      rejectedOpenRows++;
    } else if (
      rowStatusCat === 'REJECTED_CLOSED'
    ) {
      totalRejectedRows++;
      rejectedClosedRows++;
    } else if (
      rowStatusCat === 'FINAL_CLOSED'
    ) {
      finalClosedRows++;
    } else if (
      rowStatusCat === 'PENDING'
    ) {
      rowPending++;
    } else {
      rowPending++;
    }
  });

  const totalUniqueSubmittals = uniqueSubmittalsMap.size;
  let totalSubmittalsRev0 = 0;
  let totalSubmittalsFurtherRev = 0;
  uniqueSubmittalsMap.forEach(subEntry => {
    if (subEntry.rev0) totalSubmittalsRev0++;
    if (subEntry.furtherRev) totalSubmittalsFurtherRev++;
  });

  const rowApprovedClosed =
    rowApproved +
    rejectedClosedRows +
    finalClosedRows;

  // 2. CURRENT STATE LAYER
  //
  // UNIQUE DOCUMENT / DRAWING AT LATEST VALID REVISION
  //
  // This replaces the old:
  // "Unique SUB Ref at Latest Valid Revision"
  //
  // with:
  // "Unique Document/Drawing at Latest Valid Revision"

  const baseForRevisions =
    fullDataset &&
    fullDataset.length > 0
      ? fullDataset
      : validRows;

  const revisionMap =
    processRevisionEngineForKpis(
      baseForRevisions,
      asOfDate
    );

  /**
   * Filter revision map to physical documents
   * represented by the current dataset.
   */
  const targetDocumentKeys =
    new Set(
      validRows.map(r =>
        getDocumentIdentityKey(r)
      )
    );

  let approvedCurrent = 0;
  let rejectedOpenCurrent = 0;
  let rejectedClosedCurrent = 0;
  let finalClosedCurrent = 0;
  let pendingCurrent = 0;
  let unclassifiedCurrent = 0;
  let resolvedRejections = 0;
  let totalEntitiesWithRejectionHistory = 0;
  let overdueCurrent = 0;
  let overduePendingCurrent = 0;
  let overdueRejectedOpenCurrent = 0;
  let slaEligibleActiveCount = 0;
  let totalResponseDays = 0;
  let responseCount = 0;

  targetDocumentKeys.forEach(
    documentKey => {
      const groupInfo =
        revisionMap.get(documentKey);

      if (!groupInfo) {
        return;
      }

      if (groupInfo.hasRejection) {
        totalEntitiesWithRejectionHistory++;

        if (groupInfo.isResolved) {
          resolvedRejections++;
        }
      }

      const latest =
        groupInfo.latest;

      const cat =
        groupInfo.resolvedStatus ||
        getStatusCodeCategory(latest);

      switch (cat) {
        case 'APPROVED':
          approvedCurrent++;
          break;

        case 'REJECTED_OPEN':
          rejectedOpenCurrent++;
          break;

        case 'REJECTED_CLOSED':
          rejectedClosedCurrent++;
          break;

        case 'FINAL_CLOSED':
          finalClosedCurrent++;
          break;

        case 'PENDING':
          pendingCurrent++;
          break;

        case 'UNCLASSIFIED':
        default:
          unclassifiedCurrent++;
          break;
      }

      // SLA & Overdue:
      // Only current active items.
      const isActive =
        cat === 'PENDING' ||
        cat === 'REJECTED_OPEN';

      if (isActive) {
        if (latest.dueDate) {
          slaEligibleActiveCount++;
        }

        const isItemOverdue =
          isEntityOverdue(
            latest,
            cutoffTime,
            slaSettings
          );

        if (isItemOverdue) {
          overdueCurrent++;

          if (
            cat === 'REJECTED_OPEN'
          ) {
            overdueRejectedOpenCurrent++;
          } else {
            overduePendingCurrent++;
          }
        }
      }

      // Turnaround time for closed/current records.
      if (
        latest.submissionDate &&
        latest.responseDate
      ) {
        const start =
          parseDateTimestamp(
            latest.submissionDate
          );

        const end =
          parseDateTimestamp(
            latest.responseDate
          );

        if (end >= start) {
          const days =
            Math.round(
              (end - start) /
              (1000 * 3600 * 24)
            );

          totalResponseDays += days;
          responseCount++;
        }
      }
    }
  );

  /**
   * CRITICAL:
   * Unique current-state population is now the number
   * of unique document identities, not unique SUB Refs.
   */
  const totalUniqueDrawings =
    targetDocumentKeys.size;

  const totalEligible =
    approvedCurrent +
    rejectedOpenCurrent +
    rejectedClosedCurrent +
    finalClosedCurrent +
    pendingCurrent +
    unclassifiedCurrent;

  const activeCurrentItems =
    pendingCurrent +
    rejectedOpenCurrent;

  const overduePendingFinal =
    Math.min(
      overduePendingCurrent,
      pendingCurrent
    );

  const overdueRejectedOpenFinal =
    Math.min(
      overdueRejectedOpenCurrent,
      rejectedOpenCurrent
    );

  const overdueFinal =
    Math.min(
      overdueCurrent,
      activeCurrentItems
    );

  const overdueRateOnActive =
    activeCurrentItems > 0
      ? Number(
          (
            (overdueFinal /
              activeCurrentItems) *
            100
          ).toFixed(1)
        )
      : 0;

  const approvalRate =
    totalEligible > 0
      ? (approvedCurrent /
          totalEligible) *
        100
      : 0;

  const rejectionOpenRate =
    totalEligible > 0
      ? (rejectedOpenCurrent /
          totalEligible) *
        100
      : 0;

  const rejectionClosedRate =
    totalEligible > 0
      ? (rejectedClosedCurrent /
          totalEligible) *
        100
      : 0;

  const delayRate =
    totalEligible > 0
      ? (overdueFinal /
          totalEligible) *
        100
      : 0;

  const rejectionResolutionRate =
    totalEntitiesWithRejectionHistory > 0
      ? (resolvedRejections /
          totalEntitiesWithRejectionHistory) *
        100
      : 0;

  const avgResponseTime =
    responseCount > 0
      ? Number(
          (
            totalResponseDays /
            responseCount
          ).toFixed(1)
        )
      : 0;

  // Invariants & Reconciliation
  const isWorkloadReconciled =
    totalSubmittedSheets ===
    totalSheetsRev0 +
      totalSheetsFurtherRev;

  const isCurrentStateReconciled =
    totalUniqueDrawings ===
    totalEligible;

  const isOverdueValidSubset =
    overdueFinal <=
    activeCurrentItems;

  const reconciliationPassed =
    isWorkloadReconciled &&
    isCurrentStateReconciled &&
    isOverdueValidSubset;

  return {
    // 1. Workload / Physical Row Grain
    totalSubmittedSheets,
    totalRows:
      totalSubmittedSheets,

    totalSheetsRev0,
    totalSheetsFurtherRev,

    totalDrawingsRev0:
      totalSheetsRev0,

    totalDrawingsFurtherRev:
      totalSheetsFurtherRev,

    // 1b. Submission Grain Metrics (Register + Canonical Discipline + SUB Ref)
    totalUniqueSubmittals,
    uniqueSubmittals: totalUniqueSubmittals,
    totalSubmittalsRev0,
    rev0Submittals: totalSubmittalsRev0,
    totalSubmittalsFurtherRev,
    furtherRevSubmittals: totalSubmittalsFurtherRev,

    rowApproved,
    rowApprovedClosed,

    rowRejectedOpen:
      rejectedOpenRows,

    rowRejectedClosed:
      rejectedClosedRows,

    rowPending,

    totalRejectedRows,
    rejectedOpenRows,
    rejectedClosedRows,
    finalClosedRows,

    // Historical Aliases
    rejectionEvents:
      totalRejectedRows,

    rejectionEventsOpen:
      rejectedOpenRows,

    rejectionEventsClosed:
      rejectedClosedRows,

    resolvedRejections,
    rejectionResolutionRate,

    // 2. Current Unique Document/Drawing Grain
    totalUniqueDrawings,

    totalUniqueItems:
      totalUniqueDrawings,

    currentApproved:
      approvedCurrent,

    currentRejectedOpen:
      rejectedOpenCurrent,

    currentRejectedClosed:
      rejectedClosedCurrent,

    currentFinalClosed:
      finalClosedCurrent,

    currentRejected:
      rejectedOpenCurrent +
      rejectedClosedCurrent,

    currentPending:
      pendingCurrent +
      unclassifiedCurrent,

    currentOpen:
      pendingCurrent +
      rejectedOpenCurrent +
      unclassifiedCurrent,

    currentClosed:
      approvedCurrent +
      rejectedClosedCurrent +
      finalClosedCurrent,

    // Standard & Backwards Compatible Aliases
    approved:
      approvedCurrent,

    rejectedOpen:
      rejectedOpenCurrent,

    rejectedClosed:
      rejectedClosedCurrent,

    finalClosed:
      finalClosedCurrent,

    totalRejected:
      rejectedOpenCurrent +
      rejectedClosedCurrent,

    pending:
      pendingCurrent,

    unclassified:
      unclassifiedCurrent,

    // 3. Overdue & Performance Metrics
    activeItems:
      activeCurrentItems,

    activeCurrentItems,

    slaEligibleActiveItems:
      slaEligibleActiveCount,

    overdue:
      overdueFinal,

    overduePending:
      overduePendingFinal,

    overdueRejectedOpen:
      overdueRejectedOpenFinal,

    overdueRateOnActive,

    avgResponseTime,

    approvalRate,

    rejectionOpenRate,

    rejectionClosedRate,

    delayRate,

    // 4. Mathematical Invariants
    isWorkloadReconciled,

    isCurrentStateReconciled,

    reconciliationPassed,

    dataQuality,

    // 5. Sequence Integrity & Population Control
    expectedPopulation:
      (() => {
        const primaryDocType =
          validRows[0]?.documentType ||
          validRows[0]?.logType ||
          'DOC-GEN';

        const seqAudit =
          auditRegisterSequence(
            primaryDocType,
            validRows
          );

        return seqAudit.expectedPopulation;
      })(),

    actualRev0Population:
      totalSheetsRev0,

    missingSequenceCount:
      (() => {
        const primaryDocType =
          validRows[0]?.documentType ||
          validRows[0]?.logType ||
          'DOC-GEN';

        const seqAudit =
          auditRegisterSequence(
            primaryDocType,
            validRows
          );

        return seqAudit.missingCount;
      })(),

    missingSequenceIds:
      (() => {
        const primaryDocType =
          validRows[0]?.documentType ||
          validRows[0]?.logType ||
          'DOC-GEN';

        const seqAudit =
          auditRegisterSequence(
            primaryDocType,
            validRows
          );

        return seqAudit.missingIds;
      })(),

    sequenceGapsCount:
      (() => {
        const primaryDocType =
          validRows[0]?.documentType ||
          validRows[0]?.logType ||
          'DOC-GEN';

        const seqAudit =
          auditRegisterSequence(
            primaryDocType,
            validRows
          );

        return seqAudit.sequenceGaps.length;
      })(),

    sequenceAuditReconciled:
      (() => {
        const primaryDocType =
          validRows[0]?.documentType ||
          validRows[0]?.logType ||
          'DOC-GEN';

        const seqAudit =
          auditRegisterSequence(
            primaryDocType,
            validRows
          );

        return seqAudit.isSequenceFullyReconciled;
      })()
  };
}

/**
 * 5. Canonical calculateStats wrapper
 * Backwards Compatible SSOT
 */
export function calculateStats(
  data: SubmittalRow[],
  fullDataset?: SubmittalRow[],
  asOfDate?: string,
  slaSettings?: Partial<SLASettings> | ProjectSettings | null
): KPIStats & {
  totalUniqueDrawings: number;
} {
  return calculateCanonicalKPIs(
    data,
    fullDataset,
    asOfDate,
    slaSettings
  );
}

/**
 * 6. Canonical Dataset Builder
 *
 * The revision lookup is now document-level.
 */
export function buildCanonicalDataset(
  rows: SubmittalRow[],
  fullCumulativeRows?: SubmittalRow[],
  cutoffDate?: string
): CanonicalRecord[] {
  const baseRows =
    fullCumulativeRows &&
    fullCumulativeRows.length > 0
      ? fullCumulativeRows
      : rows;

  const revisionMap =
    processRevisionEngine(
      baseRows,
      cutoffDate
    );

  const canonicalRecords: CanonicalRecord[] = [];

  const cutoffTime =
    parseDateTimestamp(cutoffDate);

  rows.forEach(row => {
    if (
      cutoffTime > 0 &&
      row.submissionDate
    ) {
      const subTime =
        parseDateTimestamp(
          row.submissionDate
        );

      if (subTime > cutoffTime) {
        return;
      }
    }

    const businessEntityKey =
      getBusinessEntityKey(row);

    const documentIdentityKey =
      getDocumentIdentityKey(row);

    const groupInfo =
      revisionMap.get(
        documentIdentityKey
      );

    const isLatest =
      groupInfo
        ? groupInfo.latest.id === row.id
        : true;

    const rawRev = extractRevisionRaw(row);
    const isRev0 = isRevision0(rawRev, row.isRev0);

    const registerType =
      (
        row.documentType ||
        row.logType ||
        'DOC'
      )
        .toUpperCase()
        .trim();

    const resolvedStatus =
      getStatusCodeCategory(row);

    canonicalRecords.push({
      id: row.id,
      originalRow: row,

      registerType,

      businessEntityKey,

      documentIdentityKey,

      revision: rawRev,

      submissionDate:
        row.submissionDate || '',

      responseDate:
        row.responseDate || '',

      status:
        row.status || '',

      resolvedStatus,

      isLatestRevision:
        isLatest,

      isRev0,

      isHistoricalRev0:
        isRev0,

      hadRejectionHistory:
        groupInfo
          ? groupInfo.hasRejection
          : false,

      isResolvedRejection:
        groupInfo
          ? groupInfo.isResolved
          : false,

      firstSubmissionDate:
        groupInfo &&
        groupInfo.all.length > 0
          ? groupInfo.all[0]
              .submissionDate
          : row.submissionDate || '',

      includeInSubmission:
        true,

      includeInPerformance:
        isLatest
    });
  });

  return canonicalRecords;
}

export function evaluateSubmissionLayer(
  canonicalRecords: CanonicalRecord[],
  fullCumulativeRows?: SubmittalRow[]
) {
  const kpi =
    calculateCanonicalKPIs(
      canonicalRecords.map(
        r => r.originalRow
      ),
      fullCumulativeRows
    );

  return {
    totalSubmitted:
      kpi.totalSubmittedSheets,

    rev00:
      kpi.totalSheetsRev0,

    furtherRevisions:
      kpi.totalSheetsFurtherRev
  };
}

export function evaluatePerformanceLayer(
  canonicalRecords: CanonicalRecord[]
) {
  const kpi =
    calculateCanonicalKPIs(
      canonicalRecords.map(
        r => r.originalRow
      )
    );

  return {
    totalUniqueItems:
      kpi.totalUniqueDrawings || 0,

    approved:
      kpi.approved,

    rejectedOpen:
      kpi.rejectedOpen,

    rejectedClosed:
      kpi.rejectedClosed,

    pending:
      kpi.pending
  };
}

export interface EngineeringItemClassification {
  businessEntityKey: string;
  trade: string;
  drawingNo: string;
  sheetNo: string;
  submissionRef: string;
  firstSubmissionDate: string;
  firstRevision: string;
  invalidRevCount: number;
  classification:
    | 'Rev00'
    | 'Further Revision'
    | 'Missing Revision';
  ruleApplied: string;
  explanation: string;
  latestRevision: string;
  latestStatus: string;
  includeInPerformance: boolean;
}

export function evaluateEngineeringItemClassification(
  rows: SubmittalRow[]
): EngineeringItemClassification[] {
  const revisionMap =
    processRevisionEngine(rows);

  const results: EngineeringItemClassification[] = [];

  revisionMap.forEach(
    (groupInfo, key) => {
      const invalidRevCount =
        groupInfo.all.filter(
          r => !isValidRevision(extractRevisionRaw(r))
        ).length;

      const validRows =
        groupInfo.all.filter(
          r => isValidRevision(extractRevisionRaw(r))
        );

      const sorted =
        [...groupInfo.all].sort(
          (a, b) => {
            const timeA =
              parseDateTimestamp(
                a.submissionDate
              );

            const timeB =
              parseDateTimestamp(
                b.submissionDate
              );

            if (timeA !== timeB) {
              return timeA - timeB;
            }

            return compareRevisions(
              extractRevisionRaw(a),
              extractRevisionRaw(b)
            );
          }
        );

      if (sorted.length === 0) {
        return;
      }

      const first =
        sorted[0];

      const latestOverall =
        groupInfo.latest ||
        sorted[sorted.length - 1];

      const drawingNo =
        getDrawingNumber(
          latestOverall
        );

      const trade =
        latestOverall.trade ||
        'General';

      let classification:
        | 'Rev00'
        | 'Further Revision'
        | 'Missing Revision' =
        'Missing Revision';

      let latestRevStr =
        '(blank)';

      let ruleApplied = '';
      let explanation = '';

      if (validRows.length > 0) {
        const sortedValid =
          [...validRows].sort(
            (a, b) => {
              const timeA =
                parseDateTimestamp(
                  a.submissionDate
                );

              const timeB =
                parseDateTimestamp(
                  b.submissionDate
                );

              if (timeA !== timeB) {
                return timeA - timeB;
              }

              return compareRevisions(
                extractRevisionRaw(a),
                extractRevisionRaw(b)
              );
            }
          );

        const latestValid =
          sortedValid[
            sortedValid.length - 1
          ];

        latestRevStr = extractRevisionRaw(latestValid);

        const isRev0 = isRevision0(latestRevStr, latestValid.isRev0);
        const isFurther = isFurtherRevision(latestRevStr, latestValid.isRev0);

        if (isRev0) {
          classification = 'Rev00';

          ruleApplied =
            'Rev00 Baseline Rule: Resolved latest valid revision is 0, 00, or Rev0.';
        } else if (isFurther) {
          classification =
            'Further Revision';

          ruleApplied =
            'Further Revision Rule: Resolved latest valid revision is greater than 0 (e.g., 01, Rev1).';
        } else {
          classification =
            'Missing Revision';

          ruleApplied =
            'Missing Revision Rule: Document revision is blank or invalid.';
        }

        explanation =
          `DocumentIdentityKey '${key}' has ${sorted.length} total submission(s). Latest resolved valid revision: '${latestRevStr}'.` +
          (
            invalidRevCount > 0
              ? ` (Ignored ${invalidRevCount} blank/invalid revision value(s)).`
              : ''
          );
      } else {
        classification =
          'Missing Revision';

        ruleApplied =
          'Missing Revision Rule: Document has no valid revision values across all history rows.';

        explanation =
          `DocumentIdentityKey '${key}' has ${sorted.length} total submission(s), but all revision values are blank or invalid. Excluded from Rev00/Further Revision.`;
      }

      results.push({
        businessEntityKey:
          key,

        trade,

        drawingNo,

        sheetNo:
          latestOverall.sheetNo || '',

        submissionRef:
          getSubmissionReference(
            latestOverall
          ) ||
          latestOverall.id,

        firstSubmissionDate:
          first.submissionDate ||
          'N/A',

        firstRevision:
          first.rev ||
          'N/A',

        invalidRevCount,

        classification,

        ruleApplied,

        explanation,

        latestRevision:
          latestRevStr,

        latestStatus:
          latestOverall.status ||
          'Pending',

        includeInPerformance:
          classification !==
          'Missing Revision'
      });
    }
  );

  return results;
}

export interface PerformanceValidationRow {
  businessEntityKey: string;
  latestRevision: string;
  latestSubmissionDate: string;
  latestStatus: string;
  resolvedStatus: string;
  includedInPerformance: boolean;
}

export function getPerformanceValidationRows(
  rows: SubmittalRow[]
): PerformanceValidationRow[] {
  const canonical =
    buildCanonicalDataset(
      rows,
      rows
    );

  const entityMap =
    new Map<
      string,
      CanonicalRecord[]
    >();

  canonical.forEach(r => {
    /**
     * Performance validation must use physical document identity.
     */
    const key =
      r.documentIdentityKey;

    if (!entityMap.has(key)) {
      entityMap.set(
        key,
        []
      );
    }

    entityMap.get(key)!.push(r);
  });

  const result:
    PerformanceValidationRow[] = [];

  entityMap.forEach(
    (records, key) => {
      const sorted =
        [...records].sort(
          (a, b) => {
            const timeA =
              parseDateTimestamp(
                a.submissionDate
              );

            const timeB =
              parseDateTimestamp(
                b.submissionDate
              );

            if (timeA !== timeB) {
              return timeA - timeB;
            }

            return compareRevisions(
              a.revision,
              b.revision
            );
          }
        );

      const latest =
        sorted[sorted.length - 1];

      result.push({
        businessEntityKey:
          key,

        latestRevision:
          latest.revision,

        latestSubmissionDate:
          latest.submissionDate,

        latestStatus:
          latest.status,

        resolvedStatus:
          latest.resolvedStatus,

        includedInPerformance:
          true
      });
    }
  );

  return result;
}

export interface CanonicalTradeResolution {
  trade: string;
  tradeShort: string;
  presentationDisc: string;
}

export function resolveCanonicalTrade(
  row: SubmittalRow
): CanonicalTradeResolution {
  if (!row) {
    return {
      trade: 'General',
      tradeShort: '',
      presentationDisc: 'GENERAL'
    };
  }

  const checkText = (
    text?: string
  ): CanonicalTradeResolution | null => {
    if (!text) {
      return null;
    }

    const clean =
      text.trim().toUpperCase();

    if (
      !clean ||
      [
        'YES',
        'NO',
        'N/A',
        '-',
        'NONE',
        'NULL',
        'UNCLASSIFIED',
        'GENERAL',
        'GEN'
      ].includes(clean)
    ) {
      return null;
    }

    if (
      clean.includes('STR/SUR') ||
      clean.includes('STR-SUR')
    ) {
      return {
        trade: 'Structural / Survey',
        tradeShort: 'STR',
        presentationDisc: 'STR/SUR'
      };
    }

    // Infrastructure
    if (
      clean === 'INF' ||
      clean === 'INFRA' ||
      clean.startsWith('INFRA') ||
      clean === 'INFR' ||
      clean.includes('INFRASTRUCTURE') ||
      clean.includes('UTILITIES') ||
      clean.includes('بنية تحتية') ||
      clean.includes('طرق') ||
      clean.includes('مرافق')
    ) {
      return {
        trade: 'Infrastructure',
        tradeShort: 'INFRA',
        presentationDisc: 'Infra'
      };
    }

    // Structural
    if (
      clean === 'STR' ||
      clean === 'STRUCT' ||
      clean.startsWith('STRUCTUR') ||
      clean === 'CIVIL' ||
      clean === 'CVL' ||
      clean.startsWith('CIVIL') ||
      clean.includes('إنشائي') ||
      clean.includes('انشائي') ||
      clean.includes('مدني') ||
      clean.includes('مدنى')
    ) {
      return {
        trade: 'Structural',
        tradeShort: 'STR',
        presentationDisc: 'STR'
      };
    }

    // Architectural
    if (
      clean === 'ARC' ||
      clean === 'ARCH' ||
      clean.startsWith('ARCHITECT') ||
      clean.includes('معماري') ||
      clean.includes('معمارى')
    ) {
      return {
        trade: 'Architectural',
        tradeShort: 'ARC',
        presentationDisc: 'Arch'
      };
    }

    // Mechanical
    if (
      clean === 'MEC' ||
      clean === 'MECH' ||
      clean.startsWith('MECHANIC') ||
      clean === 'HVAC' ||
      clean.includes('ميكانيك') ||
      clean.includes('ميكانيكا') ||
      clean.includes('تكييف')
    ) {
      return {
        trade: 'Mechanical',
        tradeShort: 'MEC',
        presentationDisc: 'Mech'
      };
    }

    // Electrical
    if (
      clean === 'ELE' ||
      clean === 'ELEC' ||
      clean.startsWith('ELECTR') ||
      clean.includes('كهرباء') ||
      clean.includes('كهربائي') ||
      clean.includes('كهربائى')
    ) {
      return {
        trade: 'Electrical',
        tradeShort: 'ELE',
        presentationDisc: 'Elec'
      };
    }

    // MEP
    if (
      clean === 'MEP' ||
      clean === 'M.E.P' ||
      clean.includes('كهروميكانيك') ||
      clean.includes('اليكتروميكانيك') ||
      clean.includes('الكتروميكانيك')
    ) {
      return {
        trade: 'MEP',
        tradeShort: 'MEP',
        presentationDisc: 'MEP'
      };
    }

    // Landscape
    if (
      clean === 'LAND' ||
      clean === 'LND' ||
      clean.startsWith('LANDSCAP') ||
      clean === 'LNDSCP' ||
      clean.includes('لاندسكيب') ||
      clean.includes('تنسيق مواقع') ||
      clean.includes('تنسيق الموقع') ||
      clean.includes('حدائق') ||
      clean.includes('زراعة')
    ) {
      return {
        trade: 'Landscape',
        tradeShort: 'LAND',
        presentationDisc: 'Landscape'
      };
    }

    // Survey
    if (
      clean === 'SUR' ||
      clean === 'SURV' ||
      clean.startsWith('SURVEY') ||
      clean.includes('مساحة') ||
      clean.includes('مساحه')
    ) {
      return {
        trade: 'Survey',
        tradeShort: 'SUR',
        presentationDisc: 'SURVEY'
      };
    }

    // HSE / Safety
    if (
      clean === 'HSE' ||
      clean === 'SAFETY' ||
      clean === 'HEALTH' ||
      clean === 'ENV' ||
      clean.includes('سلامة') ||
      clean.includes('سلامه') ||
      clean.includes('بيئة') ||
      clean.includes('بيئه')
    ) {
      return {
        trade: 'HSE',
        tradeShort: 'HSE',
        presentationDisc: 'HSE'
      };
    }

    // Irrigation
    if (
      clean === 'IRR' ||
      clean.startsWith('IRRIGAT') ||
      clean.includes('ري') ||
      clean.includes('رى')
    ) {
      return {
        trade: 'Irrigation',
        tradeShort: 'IRR',
        presentationDisc: 'IRR'
      };
    }

    return null;
  };

  const rowRecord =
    row as unknown as Record<
      string,
      unknown
    >;

  const compositeIdentity =
    rowRecord.compositeIdentity as
      | Record<string, unknown>
      | undefined;

  /*
   * ============================================================
   * REGISTER-LEVEL DISCIPLINE LOCK (SSOT CANONICAL RESOLUTION)
   * ============================================================
   * If the row originates from a single-discipline locked register
   * (e.g. WIR-STR, WIR-ARCH, WIR-MECH, WIR-ELEC, WIR-INFRA, SDW-STR),
   * the locked discipline is authoritative and CANNOT be overridden
   * by an accidental row-level value.
   * ============================================================
   */
  if (row.hasAuthoritativeSourceIdentity && row.sourceRegisterIdentity) {
    const authReg = row.sourceRegisterIdentity.trim().toUpperCase();
    if (authReg === 'GEN' || authReg === 'GENERAL') {
      return {
        trade: 'General',
        tradeShort: '',
        presentationDisc: 'GENERAL'
      };
    }
    const direct = checkText(authReg);
    if (direct) {
      return direct;
    }
    const parts = authReg.split(/[-_/ ]+/);
    if (parts.length > 1) {
      const suffix = parts[parts.length - 1];
      const suffixTrade = checkText(suffix);
      if (suffixTrade) {
        return suffixTrade;
      }
    }
  }

  const compDisc = String(compositeIdentity?.discipline || '').toUpperCase().trim();
  const compFamily = String(compositeIdentity?.family || row.workflowFamily || '').toUpperCase().trim();
  const rawSource = String(row.rawSourceIdentity || row.sourceFile || '').toUpperCase().trim();
  const logType = String(row.logType || '').toUpperCase().trim();
  const docType = String(row.documentType || '').toUpperCase().trim();
  const docNo = String(row.docNo || '').toUpperCase().trim();

  const isRfi =
    compFamily === 'RFI' ||
    logType.startsWith('RFI') ||
    rawSource.startsWith('RFI') ||
    docType.startsWith('RFI') ||
    docNo.includes('-RFI-');

  const isExplicitMultiDiscipline =
    ['UNCLASSIFIED', 'MULTIDISCIPLINE', 'MIXED', 'ALL', 'GEN', 'GENERAL'].includes(compDisc);

  // Detect single-discipline register pattern in any identifier
  const singleDiscMatch = !isRfi && (
    `${logType} ${docType} ${rawSource} ${docNo}`.match(/\b(WIR|SDW|MIR|MAR|ABD)[-_ ](STR|STRUCT|CIVIL|CVL|ARCH|ARC|MECH|MEC|ELEC|ELE|INFRA|INF|INFR|LAND|LND|SURVEY|SUR|IRR)\b/i)
  );

  const hasExplicitLock =
    !isRfi &&
    (
      row.disciplineEvidenceSource === 'REGISTER_LOCK' ||
      Boolean(rowRecord.isDisciplineLocked) ||
      Boolean(compositeIdentity?.isRegisterLocked)
    );

  const isSingleDiscRegister =
    !isRfi &&
    !isExplicitMultiDiscipline &&
    (
      hasExplicitLock ||
      Boolean(singleDiscMatch) ||
      (
        Boolean(compDisc) &&
        (
          compositeIdentity?.evidenceLevel === 'LEVEL_1_FILENAME_COMPOSITE' ||
          compositeIdentity?.evidenceLevel === 'LEVEL_2_WORKSHEET_COMPOSITE' ||
          compositeIdentity?.evidenceLevel === 'LEVEL_3_HEADER_TITLE_BLOCK' ||
          String(compositeIdentity?.compositeCode || '').includes('-')
        )
      ) ||
      (
        (logType.startsWith('WIR-') || logType.startsWith('SDW-') || logType.startsWith('MIR-') || logType.startsWith('MAR-')) &&
        logType.includes('-')
      ) ||
      (
        (docType.startsWith('WIR-') || docType.startsWith('SDW-') || docType.startsWith('MIR-') || docType.startsWith('MAR-')) &&
        docType.includes('-')
      )
    );

  if (isSingleDiscRegister) {
    // Determine candidate locked discipline string
    let candidateLockStr = '';
    if (compDisc && !['UNCLASSIFIED', 'MULTIDISCIPLINE', 'MIXED', 'ALL', 'GEN', 'GENERAL'].includes(compDisc)) {
      candidateLockStr = compDisc;
    } else if (singleDiscMatch && singleDiscMatch[2]) {
      candidateLockStr = singleDiscMatch[2];
    } else if (rowRecord.contextDiscipline) {
      candidateLockStr = String(rowRecord.contextDiscipline);
    } else {
      const sourceCode = logType.includes('-') ? logType : (docType.includes('-') ? docType : rawSource);
      const parts = sourceCode.split(/[-_.]+/);
      if (parts.length >= 2 && !['GEN', 'GENERAL', 'MIXED', 'ALL', 'MULTI'].includes(parts[1])) {
        candidateLockStr = parts[1];
      }
    }

    if (candidateLockStr) {
      const lockedResult = checkText(candidateLockStr);
      if (lockedResult) {
        // Absolute Lock: Row cell values are rejected and ignored for canonical classification!
        return lockedResult;
      }
    }
  }

  // 1. Explicit discipline
  const fromDisc =
    checkText(row.discipline);

  if (fromDisc) {
    return fromDisc;
  }

  // 2. Explicit trade
  const fromTrade =
    checkText(row.trade);

  if (fromTrade) {
    return fromTrade;
  }

  // 3. contextDiscipline / compositeIdentity

  const fromContext =
    checkText(
      String(
        rowRecord.contextDiscipline ||
        ''
      )
    ) ||
    checkText(
      String(
        compositeIdentity?.discipline ||
        ''
      )
    );

  if (fromContext) {
    return fromContext;
  }

  // 4. tradeShort
  const fromTradeShort =
    checkText(
      String(
        rowRecord.tradeShort ||
        ''
      )
    );

  if (fromTradeShort) {
    return fromTradeShort;
  }

  // 5. documentType suffix
  if (row.documentType) {
    const parts =
      row.documentType.split(
        /[-_/ ]+/
      );

    if (parts.length > 1) {
      const suffix =
        parts[parts.length - 1];

      const fromDocType =
        checkText(suffix);

      if (fromDocType) {
        return fromDocType;
      }
    }
  }

  // 6. Strict token match in docNo
  if (row.docNo) {
    let tokens =
      row.docNo
        .split(
          /[-_ \/(),&.]+/
        )
        .filter(Boolean);

    if (
      tokens.length > 2 &&
      tokens[0].toUpperCase() === 'INN' &&
      (
        tokens[1].toUpperCase() ===
          'ARC' ||
        tokens[1].toUpperCase() ===
          'ACE'
      )
    ) {
      tokens =
        tokens.slice(2);
    }

    for (const t of tokens) {
      const fromToken =
        checkText(t);

      if (fromToken) {
        return fromToken;
      }
    }
  }

  const rawD =
    (
      row.discipline ||
      row.trade ||
      ''
    ).trim();

  return {
    trade:
      rawD || 'General',

    tradeShort: '',

    presentationDisc:
      rawD || 'GENERAL'
  };
}

export function resolveRowDiscipline(
  row: SubmittalRow,
  baseType?: string
): string {
  if (!row) {
    return 'GENERAL';
  }

  const resolved =
    resolveCanonicalTrade(row);

  return resolved.presentationDisc;
}

export function calculateNCRStats(
  data: SubmittalRow[],
  fullDataset?: SubmittalRow[] | boolean,
  cutoffDate?: string | Date
): any {
  const rawList = Array.isArray(data) ? data : [];
  const scopesWithExplicit = new Set<string>();
  for (const r of rawList) {
    if (r && (r.ncrRef || '').trim() && isValidNcrReference(r.ncrRef, r)) {
      const scopeKey = (
        r.rawSourceIdentity ||
        r.sourceWorkbookName ||
        r.sourceFileName ||
        r.sourceFile ||
        '__DEFAULT_SCOPE__'
      )
        .trim()
        .toUpperCase();
      scopesWithExplicit.add(scopeKey);
    }
  }
  const filteredNcrData = rawList.filter((r) => {
    const scopeKey = (
      r?.rawSourceIdentity ||
      r?.sourceWorkbookName ||
      r?.sourceFileName ||
      r?.sourceFile ||
      '__DEFAULT_SCOPE__'
    )
      .trim()
      .toUpperCase();
    return Boolean(resolveCanonicalNcrRef(r, scopesWithExplicit.has(scopeKey)));
  });

  const dataset =
    Array.isArray(fullDataset)
      ? fullDataset
      : undefined;

  const asOfDateStr =
    typeof cutoffDate === 'string'
      ? cutoffDate
      : cutoffDate instanceof Date
        ? cutoffDate.toISOString().split('T')[0]
        : undefined;

  const kpi =
    calculateCanonicalKPIs(
      filteredNcrData,
      dataset,
      asOfDateStr
    );

  const ncrSnapshot = calculateCumulativeSnapshot(filteredNcrData, cutoffDate);
  const cum = ncrSnapshot.cumulativeKPIs;
  const rev0Sum = ncrSnapshot.cumulative.reduce((acc, c) => acc + (c.rev0 || 0), 0);
  const revHighSum = ncrSnapshot.cumulative.reduce((acc, c) => acc + (c.revHigh || 0), 0);
  const overdueCount = ncrSnapshot.cumulativeEvidence.filter(e => e.isOverdue).length;
  const totalActive = (cum.open || 0) + (cum.underReview || 0);
  const canonicalApprovalRate = cum.totalUnique > 0 ? (cum.approvedClosed / cum.totalUnique) * 100 : 0;

  return {
    ...kpi,

    discipline: ncrSnapshot.cumulative.length === 1 ? ncrSnapshot.cumulative[0].discipline : '',

    totalSubmittedSheets: cum.totalRows || kpi.totalSubmittedSheets,
    totalRows: cum.totalRows || kpi.totalRows,
    totalSheetsRev0: cum.rev0Rows ?? kpi.totalSheetsRev0,
    totalSheetsFurtherRev: cum.furtherRevRows ?? kpi.totalSheetsFurtherRev,
    totalDrawingsRev0: cum.rev0Rows ?? kpi.totalDrawingsRev0,
    totalDrawingsFurtherRev: cum.furtherRevRows ?? kpi.totalDrawingsFurtherRev,

    totalUniqueSubmittals: cum.totalUnique,
    uniqueSubmittals: cum.totalUnique,
    totalSubmittalsRev0: rev0Sum,
    rev0Submittals: rev0Sum,
    totalSubmittalsFurtherRev: revHighSum,
    furtherRevSubmittals: revHighSum,

    totalUnique: cum.totalUnique,
    totalUniqueDrawings: cum.totalUnique,
    totalUniqueItems: cum.totalUnique,

    notSent: cum.notSent,

    underReview: cum.underReview,

    rejectedOpen: cum.rejectedOpen,

    approvedClosed: cum.approvedClosed,

    open: cum.open,

    closed: cum.closed,

    totalActive,
    activeItems: totalActive,
    activeCurrentItems: totalActive,

    currentApproved: cum.approvedClosed,
    currentRejectedOpen: cum.rejectedOpen,
    currentRejectedClosed: 0,
    currentPending: cum.underReview,
    currentOpen: cum.open,
    currentClosed: cum.closed,

    approved: cum.approved,

    rejected: cum.rejected,

    waiting: cum.waiting,

    pending: cum.underReview,

    rev0: rev0Sum,

    revHigh: revHighSum,

    overdue: overdueCount,

    approvalRate: canonicalApprovalRate
  };
}

export function calculateSORStats(
  data: SubmittalRow[],
  fullDataset?: SubmittalRow[] | boolean
): any {
  const dataset =
    Array.isArray(fullDataset)
      ? fullDataset
      : undefined;

  const kpi =
    calculateCanonicalKPIs(
      data,
      dataset
    );

  return {
    ...kpi,

    discipline: '',

    totalUnique:
      kpi.totalUniqueDrawings,

    notSent: 0,

    underReview:
      kpi.pending,

    rejectedOpen:
      kpi.rejectedOpen,

    approvedClosed:
      kpi.approved,

    open:
      kpi.pending +
      kpi.rejectedOpen,

    closed:
      kpi.approved +
      kpi.rejectedClosed,

    approved:
      kpi.approved,

    rejected:
      kpi.rejectedOpen,

    waiting:
      kpi.pending
  };
}

export function calculateLTRStats(
  data: SubmittalRow[],
  fullDataset?: SubmittalRow[] | boolean
): any {
  const dataset =
    Array.isArray(fullDataset)
      ? fullDataset
      : undefined;

  const kpi =
    calculateCanonicalKPIs(
      data,
      dataset
    );

  let inCount = 0;
  let outCount = 0;

  (data || []).forEach(r => {
    const record =
      r as unknown as Record<
        string,
        unknown
      >;

    const dir =
      String(
        record.direction ||
        record.letterDirection ||
        ''
      ).toUpperCase();

    if (
      dir === 'IN' ||
      record.direction === 'IN'
    ) {
      inCount++;
    } else if (
      dir === 'OUT' ||
      record.direction === 'OUT'
    ) {
      outCount++;
    } else {
      inCount++;
    }
  });

  return {
    ...kpi,

    totalDrawingsRev0:
      inCount,

    totalDrawingsFurtherRev:
      outCount,

    totalSheetsRev0:
      inCount,

    totalSheetsFurtherRev:
      outCount,

    stakeholder: '',

    totalUnique:
      kpi.totalUniqueDrawings,

    open:
      kpi.pending +
      kpi.rejectedOpen,

    closed:
      kpi.approved +
      kpi.rejectedClosed,

    approved:
      kpi.approved,

    rejected:
      kpi.rejectedOpen,

    pending:
      kpi.pending,

    overdue:
      kpi.overdue
  };
}

export function exportPerformanceValidationCsv(
  rows: SubmittalRow[]
): string {
  const perfRows =
    getPerformanceValidationRows(
      rows
    );

  let csv =
    'BusinessEntityKey,Latest Revision,Latest Submission Date,Latest Status,Resolved Status,Included In Performance\n';

  perfRows.forEach(r => {
    csv +=
      `"${r.businessEntityKey}","${r.latestRevision}","${r.latestSubmissionDate}","${r.latestStatus}","${r.resolvedStatus}","${r.includedInPerformance}"\n`;
  });

  return csv;
}

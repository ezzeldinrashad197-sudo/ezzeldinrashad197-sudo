import pptxgen from "pptxgenjs";
import { ProjectSettings, SubmittalRow } from "../types";
import { calculateStats, calculateNCRStats, calculateSORStats, calculateLTRStats, resolveRowDiscipline, calculateProjectPerformanceHealth, getClosedOpenByDocType, isEntityOverdue, processRevisionEngine, getStatusCodeCategory } from "../utils/calculations";
import { resolveUniqueSubmittalStats, resolveOfficialSubmittalRegister, resolveRowRegister, isExcludedRow } from "./managementReportOutput";
import { processNCRData, compileCanonicalNCRPresentationStats } from "./ncr/ncrEngine";
import { calculateTableLayout, getCanonicalHeader } from "./presentationLayoutEngine";
import { getPresentationRegisterLabel } from "../components/presentation/PresHelpers";

export interface TradeBreakdownRow {
    trade: string;
    uniqueRev00: number;
    uniqueFurtherRev: number;
    rev00Rows: number;
    furtherRevRows: number;
    totalRows: number;
    approved: number;
    rejected: number;
    rejectedOpen: number;
    rejectedClosed: number;
    pending: number;
    unclassified: number;
    active: number;
    count: number;
}

/**
 * Canonical Discipline / Trade Breakdown compiler shared across Presentation UI, PPTX, and PDF.
 * Uses strict canonical discipline resolution (resolveRowDiscipline) without substring/prefix matching
 * and includes all active canonical disciplines dynamically (without omitting non-core or unclassified buckets).
 */
export const computeTradeBreakdown = (
    dataset: SubmittalRow[],
    fullDataset?: SubmittalRow[],
    cutoffDate?: string | Date,
    projectInfo?: ProjectSettings | null
): TradeBreakdownRow[] => {
    const cutoffStr = typeof cutoffDate === 'string'
        ? cutoffDate
        : (cutoffDate instanceof Date ? cutoffDate.toISOString().split('T')[0] : undefined);
    const validRows = (dataset || []).filter(d => !isExcludedRow(d));
    const refDataset = fullDataset && fullDataset.length > 0 ? fullDataset : validRows;

    const preferredLabels: Record<string, string> = {
        STR: 'STR',
        ARCH: 'Arch',
        MECH: 'Mech',
        ELEC: 'Elec',
        INFRA: 'Infra',
        LANDSCAPE: 'Landscape',
        SURVEY: 'SURVEY',
        HSE: 'HSE',
        GEN: 'GEN',
        GENERAL: 'GEN'
    };
    const discOrder = ['STR', 'ARCH', 'MECH', 'ELEC', 'INFRA', 'LANDSCAPE', 'SURVEY', 'HSE', 'GEN'];

    const buckets = new Map<string, { trade: string; rows: SubmittalRow[] }>();
    validRows.forEach(d => {
        const reg = resolveRowRegister(d);
        const rawDisc = (resolveRowDiscipline(d, reg) || 'UNCLASSIFIED').trim();
        const key = rawDisc.toUpperCase();
        const displayLabel = preferredLabels[key] || rawDisc;
        if (!buckets.has(key)) {
            buckets.set(key, { trade: displayLabel, rows: [] });
        }
        buckets.get(key)!.rows.push(d);
    });

    const sortedKeys = Array.from(buckets.keys()).sort((a, b) => {
        const aIsUnclass = a === 'UNCLASSIFIED' || a === 'UNKNOWN';
        const bIsUnclass = b === 'UNCLASSIFIED' || b === 'UNKNOWN';
        if (aIsUnclass && !bIsUnclass) return 1;
        if (!aIsUnclass && bIsUnclass) return -1;
        const idxA = discOrder.indexOf(a);
        const idxB = discOrder.indexOf(b);
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return a.localeCompare(b);
    });

    return sortedKeys.map(key => {
        const bucket = buckets.get(key)!;
        const tRows = bucket.rows;
        const s = calculateStats(tRows, refDataset, cutoffStr, projectInfo);
        const subStats = resolveUniqueSubmittalStats(tRows, refDataset, cutoffStr);
        return {
            trade: bucket.trade,
            uniqueRev00: s.totalSubmittalsRev0 || 0,
            uniqueFurtherRev: s.totalSubmittalsFurtherRev || 0,
            rev00Rows: subStats.rev00,
            furtherRevRows: subStats.furtherRev,
            totalRows: subStats.totalSheets,
            approved: subStats.approved,
            rejected: subStats.rejected,
            rejectedOpen: subStats.rejectedOpen,
            rejectedClosed: subStats.rejectedClosed,
            pending: subStats.pending,
            unclassified: subStats.unclassified || 0,
            active: subStats.rejectedOpen + subStats.pending,
            count: tRows.length
        };
    });
};

export const computeExactPpiBreakdown = (globalStats: {
    approvalRate?: number;
    overdue?: number;
    totalSubmittedSheets?: number;
    totalUniqueDrawings?: number;
}) => {
    const appRate = globalStats?.approvalRate || 0;
    const totalOverdue = globalStats?.overdue || 0;
    const totalSubmitted = globalStats?.totalSubmittedSheets || 0;
    const totalBase = globalStats?.totalUniqueDrawings || totalSubmitted || 1;

    const approvalPenaltyExact = appRate >= 80 ? 0 : Math.min(35, ((80 - appRate) / 80) * 35);
    const overdueRatio = totalBase > 0 ? (totalOverdue / totalBase) : 0;
    const pendingOverduePenaltyExact = Math.min(35, overdueRatio * 100 * 0.7);
    const overdueDensityPenaltyExact = totalSubmitted > 0
        ? Math.min(30, (totalOverdue / totalSubmitted) * 100 * 0.5)
        : 0;
    const rawScore = Math.max(0, Math.min(100, 100 - approvalPenaltyExact - pendingOverduePenaltyExact - overdueDensityPenaltyExact));

    return {
        approvalPenaltyExact: Number(approvalPenaltyExact.toFixed(1)),
        pendingOverduePenaltyExact: Number(pendingOverduePenaltyExact.toFixed(1)),
        overdueDensityPenaltyExact: Number(overdueDensityPenaltyExact.toFixed(1)),
        rawScore: Number(rawScore.toFixed(1)),
        roundedScore: Math.max(0, Math.min(100, Math.round(rawScore)))
    };
};

// Compile statistics logic extracted from exportEngine
export const compileStatsForBaseType = (dataset: SubmittalRow[], bt: string, monthlyStart?: string, fullDataset?: SubmittalRow[], cutoffDate?: string | Date) => {
    const cutoffStr = typeof cutoffDate === 'string'
        ? cutoffDate
        : (cutoffDate instanceof Date ? cutoffDate.toISOString().split('T')[0] : undefined);
    if (bt === 'NCR') {
        const sourceData = fullDataset && fullDataset.length > 0 ? fullDataset : dataset;
        const { stats, totalRow, hasData } = compileCanonicalNCRPresentationStats(sourceData, monthlyStart, cutoffDate);
        return { stats, totalRow, hasData };
    }

    if (bt === 'DOC') {
        const docRows = dataset.filter(d => {
            if (isExcludedRow(d)) return false;
            const parentReg = resolveRowRegister(d);
            if (parentReg === 'DOC') return true;
            const docT = (d.documentType || 'GENERAL').toUpperCase();
            return docT.startsWith('DOC-') || docT === 'DOC';
        });

        const subRegOrder = ['DOC-ARCH', 'DOC-MECH', 'DOC-ELEC', 'DOC-GENERAL'];
        const presentSubRegs = Array.from(new Set(docRows.map(d => resolveOfficialSubmittalRegister(d)).filter(Boolean)));
        const sortedSubRegs: string[] = [];
        subRegOrder.forEach(sr => {
            if (presentSubRegs.includes(sr)) sortedSubRegs.push(sr);
        });
        presentSubRegs.forEach(sr => {
            if (!sortedSubRegs.includes(sr) && sr.startsWith('DOC')) sortedSubRegs.push(sr);
        });

        const stats = sortedSubRegs.map(subReg => {
            const subData = docRows.filter(d => resolveOfficialSubmittalRegister(d) === subReg);
            const s = calculateStats(subData, fullDataset || dataset, cutoffStr);
            const subStats = resolveUniqueSubmittalStats(subData, fullDataset || dataset, cutoffStr);
            const tRows = subStats.totalSheets;
            const curUniq = subStats.totalSubmittals;
            const superRows = Math.max(0, tRows - curUniq);
            const displayLabel = subReg === 'DOC-GENERAL' ? 'DOC-GEN' : subReg;
            return {
                discipline: displayLabel,
                rawDiscipline: subReg,
                label: displayLabel,
                TotalSubmittals: curUniq,
                CurrentUnique: curUniq,
                UniqueItems: curUniq,
                UniqueRev00: s.totalSubmittalsRev0 || 0,
                UniqueFurtherRev: s.totalSubmittalsFurtherRev || 0,
                Rev00: subStats.rev00,
                FurtherRev: subStats.furtherRev,
                TotalSheets: tRows,
                Rev00Rows: subStats.rev00,
                FurtherRevRows: subStats.furtherRev,
                TotalRows: tRows,
                Superseded: superRows,
                Approved: subStats.approved,
                RejectedOpen: subStats.rejectedOpen,
                RejectedClosed: subStats.rejectedClosed,
                Rejected: subStats.rejected,
                Pending: subStats.pending,
                Unclassified: subStats.unclassified || 0,
                Total: tRows,
                Closed: subStats.approved + subStats.rejectedClosed,
                Open: subStats.rejectedOpen + subStats.pending
            };
        });

        const totalRow = {
            discipline: "TOTAL",
            TotalSubmittals: stats.reduce((acc, curr) => acc + Number(curr.TotalSubmittals || 0), 0),
            TotalSheets: stats.reduce((acc, curr) => acc + Number((curr as any).TotalSheets || curr.TotalRows || 0), 0),
            UniqueRev00: stats.reduce((acc, curr) => acc + Number((curr as any).UniqueRev00 || 0), 0),
            UniqueFurtherRev: stats.reduce((acc, curr) => acc + Number((curr as any).UniqueFurtherRev || 0), 0),
            Rev00Rows: stats.reduce((acc, curr) => acc + Number(curr.Rev00Rows || 0), 0),
            FurtherRevRows: stats.reduce((acc, curr) => acc + Number(curr.FurtherRevRows || 0), 0),
            TotalRows: stats.reduce((acc, curr) => acc + Number(curr.TotalRows || 0), 0),
            Superseded: stats.reduce((acc, curr) => acc + Number(curr.Superseded || 0), 0),
            CurrentUnique: stats.reduce((acc, curr) => acc + Number(curr.CurrentUnique || 0), 0),
            Rev00: stats.reduce((acc, curr) => acc + Number(curr.Rev00), 0),
            FurtherRev: stats.reduce((acc, curr) => acc + Number(curr.FurtherRev), 0),
            Approved: stats.reduce((acc, curr) => acc + Number(curr.Approved), 0),
            RejectedOpen: stats.reduce((acc, curr) => acc + Number(curr.RejectedOpen), 0),
            RejectedClosed: stats.reduce((acc, curr) => acc + Number(curr.RejectedClosed), 0),
            Rejected: stats.reduce((acc, curr) => acc + Number(curr.Rejected || 0), 0),
            Pending: stats.reduce((acc, curr) => acc + Number(curr.Pending), 0),
            Unclassified: stats.reduce((acc, curr) => acc + Number((curr as any).Unclassified || 0), 0),
            Total: stats.reduce((acc, curr) => acc + Number(curr.Total), 0),
            Closed: stats.reduce((acc, curr) => acc + Number(curr.Closed), 0),
            Open: stats.reduce((acc, curr) => acc + Number(curr.Open), 0),
        };

        return { stats, totalRow, hasData: stats.reduce((acc, curr) => acc + Number(curr.Total), 0) > 0 || docRows.length > 0 };
    }

    const typeData = dataset.filter(d => {
        if (isExcludedRow(d)) return false;
        const parentReg = resolveRowRegister(d);
        if (parentReg === bt) return true;
        const docT = (d.documentType || 'GENERAL').toUpperCase();
        return docT.startsWith(`${bt}-`) || docT === bt || (bt==='NCR' && docT.includes('NCR')) || (bt==='SOR' && docT.includes('SOR')) || (bt==='RFI' && docT.includes('RFI')) || (bt==='LTR' && (docT.includes('LTR') || docT.includes('CORRES')));
    });

    let disciplinesInThisType: string[] = [];
    if (bt === 'LTR') {
       disciplinesInThisType = Array.from(new Set(typeData.map(d => d.stakeholder || 'GENERAL')));
    } else {
      const parsedDisciplines = Array.from(new Set(typeData.map(d => resolveRowDiscipline(d, bt)).filter(Boolean)));
      const activeDisciplines = parsedDisciplines.filter(d => d !== 'UNCLASSIFIED' && d !== 'UNKNOWN');
      const discOrder = ['STR', 'Arch', 'Mech', 'Elec', 'Infra', 'Landscape', 'SURVEY', 'HSE', 'GEN'];

      activeDisciplines.sort((a, b) => {
        const idxA = discOrder.findIndex(d => d.toLowerCase() === a.toLowerCase());
        const idxB = discOrder.findIndex(d => d.toLowerCase() === b.toLowerCase());
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return a.localeCompare(b);
      });

      disciplinesInThisType = activeDisciplines.length > 0 ? activeDisciplines : ['General'];
    }

    const stats = disciplinesInThisType.map((disc) => {
      const dData = typeData.filter((d) => {
          const rDisc = resolveRowDiscipline(d, bt);
          return rDisc === disc;
      });
      const s = bt === 'NCR' ? calculateNCRStats(dData, false) : (bt === 'SOR' ? calculateSORStats(dData, false) : (bt === 'LTR' ? calculateLTRStats(dData, false) : calculateStats(dData, fullDataset || dataset, cutoffStr)));
      
      const isMonthlyReport = !!monthlyStart;
      const isSheetCountType = bt === 'SDW' || bt === 'SHD' || bt === 'ABD';
      const totalWorkload = s.totalSubmittedSheets ?? ((s.totalSheetsRev0 || 0) + (s.totalSheetsFurtherRev || 0));
      const countForType = isSheetCountType || bt === 'RFI'
        ? totalWorkload
        : (isMonthlyReport
            ? totalWorkload
            : (s.totalUniqueDrawings !== undefined ? s.totalUniqueDrawings : totalWorkload));

      const tRows = s.totalSubmittedSheets || 0;
      const curUniq = s.totalUniqueDrawings !== undefined ? s.totalUniqueDrawings : ((s.approved || 0) + (s.rejectedOpen || 0) + (s.rejectedClosed || 0) + (s.pending || 0));
      const superRows = Math.max(0, tRows - curUniq);

      if (bt !== 'NCR' && bt !== 'SOR' && bt !== 'LTR') {
        const subStats = resolveUniqueSubmittalStats(dData, fullDataset || dataset, cutoffStr);
        const isRfi = bt === 'RFI';
        return {
          discipline: disc,
          TotalSubmittals: subStats.totalSubmittals,
          CurrentUnique: subStats.totalSubmittals,
          UniqueItems: subStats.totalSubmittals,
          UniqueRev00: s.totalSubmittalsRev0 || 0,
          UniqueFurtherRev: s.totalSubmittalsFurtherRev || 0,
          Rev00: subStats.rev00,
          FurtherRev: subStats.furtherRev,
          TotalSheets: subStats.totalSheets,
          Rev00Rows: subStats.rev00,
          FurtherRevRows: subStats.furtherRev,
          TotalRows: subStats.totalSheets,
          Superseded: Math.max(0, subStats.totalSheets - subStats.totalSubmittals),
          Approved: isRfi ? subStats.uniqueApproved : subStats.approved,
          RejectedOpen: isRfi ? subStats.uniqueRejectedOpen : subStats.rejectedOpen,
          RejectedClosed: isRfi ? subStats.uniqueRejectedClosed : subStats.rejectedClosed,
          Rejected: isRfi ? subStats.uniqueRejected : subStats.rejected,
          Pending: isRfi ? subStats.uniquePending : subStats.pending,
          Unclassified: isRfi ? 0 : (subStats.unclassified || 0),
          Total: countForType,
          Closed: isRfi ? getClosedOpenByDocType(bt, s).closed : (subStats.approved + subStats.rejectedClosed),
          Open: isRfi ? getClosedOpenByDocType(bt, s).open : (subStats.rejectedOpen + subStats.pending),
        };
      }

      return {
        discipline: disc,
        TotalSubmittals: curUniq,
        CurrentUnique: curUniq,
        UniqueItems: curUniq,
        UniqueRev00: s.totalSubmittalsRev0 ?? s.totalSheetsRev0 ?? 0,
        UniqueFurtherRev: s.totalSubmittalsFurtherRev ?? s.totalSheetsFurtherRev ?? 0,
        Rev00: s.totalSheetsRev0 || 0,
        FurtherRev: s.totalSheetsFurtherRev || 0,
        TotalSheets: tRows,
        Rev00Rows: s.totalSheetsRev0 || 0,
        FurtherRevRows: s.totalSheetsFurtherRev || 0,
        TotalRows: tRows,
        Superseded: superRows,
        Approved: s.approved,
        RejectedOpen: s.rejectedOpen,
        RejectedClosed: s.rejectedClosed,
        Rejected: (s.rejectedOpen || 0) + (s.rejectedClosed || 0),
        Pending: s.pending,
        Unclassified: 0,
        Total: countForType,
        Closed: getClosedOpenByDocType(bt, s).closed,
        Open: getClosedOpenByDocType(bt, s).open,
      };
    });

    const totalRow = {
      discipline: "TOTAL",
      TotalSubmittals: stats.reduce((acc, curr) => acc + Number(curr.TotalSubmittals || 0), 0),
      TotalSheets: stats.reduce((acc, curr) => acc + Number((curr as any).TotalSheets || curr.TotalRows || 0), 0),
      UniqueRev00: stats.reduce((acc, curr) => acc + Number((curr as any).UniqueRev00 || 0), 0),
      UniqueFurtherRev: stats.reduce((acc, curr) => acc + Number((curr as any).UniqueFurtherRev || 0), 0),
      Rev00Rows: stats.reduce((acc, curr) => acc + Number(curr.Rev00Rows || 0), 0),
      FurtherRevRows: stats.reduce((acc, curr) => acc + Number(curr.FurtherRevRows || 0), 0),
      TotalRows: stats.reduce((acc, curr) => acc + Number(curr.TotalRows || 0), 0),
      Superseded: stats.reduce((acc, curr) => acc + Number(curr.Superseded || 0), 0),
      CurrentUnique: stats.reduce((acc, curr) => acc + Number(curr.CurrentUnique || 0), 0),
      Rev00: stats.reduce((acc, curr) => acc + Number(curr.Rev00), 0),
      FurtherRev: stats.reduce((acc, curr) => acc + Number(curr.FurtherRev), 0),
      Approved: stats.reduce((acc, curr) => acc + Number(curr.Approved), 0),
      RejectedOpen: stats.reduce((acc, curr) => acc + Number(curr.RejectedOpen), 0),
      RejectedClosed: stats.reduce((acc, curr) => acc + Number(curr.RejectedClosed), 0),
      Rejected: stats.reduce((acc, curr) => acc + Number(curr.Rejected || 0), 0),
      Pending: stats.reduce((acc, curr) => acc + Number(curr.Pending), 0),
      Unclassified: stats.reduce((acc, curr) => acc + Number((curr as any).Unclassified || 0), 0),
      Total: stats.reduce((acc, curr) => acc + Number(curr.Total), 0),
      Closed: stats.reduce((acc, curr) => acc + Number(curr.Closed), 0),
      Open: stats.reduce((acc, curr) => acc + Number(curr.Open), 0),
    };

    return { stats, totalRow, hasData: stats.reduce((acc, curr) => acc + Number(curr.Total), 0) > 0 };
};

// Extracted Luxe branding badge renderer
export const renderLuxeLogoBox = (
    pres: pptxgen,
    slide: pptxgen.Slide,
    x: number,
    y: number,
    w: number,
    h: number,
    projectInfo: ProjectSettings | null,
    logoBase64?: string
) => {
    slide.addShape(pres.ShapeType.roundRect, {
        x,
        y,
        w,
        h,
        fill: { color: "FFFFFF" },
        line: { color: "E2E8F0", width: 1.5 }
    });

    const isSupportedRasterBase64 = typeof logoBase64 === 'string' && /^data:image\/(png|jpe?g|gif|bmp);base64,[A-Za-z0-9+/=]+/i.test(logoBase64.trim());

    if (isSupportedRasterBase64 && logoBase64) {
        const padX = w * 0.1;
        const padY = h * 0.1;
        const imgW = w - (padX * 2);
        const imgH = h - (padY * 2);

        const imgConfig: any = {
            x: x + padX,
            y: y + padY,
            w: imgW,
            h: imgH,
            data: logoBase64.trim(),
            sizing: { type: "contain", w: imgW, h: imgH }
        };

        try {
            slide.addImage(imgConfig);
        } catch {
            const cNameFallback = projectInfo?.contractorName !== "N/A"
                ? projectInfo?.contractorName
                : (projectInfo?.projectName !== "NO PROJECT CONFIGURED" ? projectInfo?.projectName : "COMPANY");
            slide.addText(cNameFallback || "COMPANY", {
                x: x + 0.05, y: y + 0.05, w: w - 0.1, h: h - 0.1,
                fontSize: 9, bold: true, color: "203864", align: "center", valign: "middle", fontFace: "Arial"
            });
        }
    } else {
        const cName = projectInfo?.contractorName !== "N/A"
            ? projectInfo?.contractorName
            : (projectInfo?.projectName !== "NO PROJECT CONFIGURED" ? projectInfo?.projectName : "COMPANY");

        let fontSize = 9;
        if (w >= 2.0) fontSize = 13;
        else if (w >= 1.3) fontSize = 11;
        else if (w < 1.1) fontSize = 7.5;

        slide.addText(cName || "COMPANY", {
            x: x + 0.05,
            y: y + 0.05,
            w: w - 0.1,
            h: h - 0.1,
            fontSize,
            bold: true,
            color: "203864",
            align: "center",
            valign: "middle",
            fontFace: "Arial"
        });
    }
};

// Extracted Header and Footer helper with complete professional metadata and brand alignment
export const defineStructusightSlideMaster = (
    pres: pptxgen,
    projectInfo: ProjectSettings | null,
    options?: any
) => {
    const primary = options?.primaryColor ? options.primaryColor.replace('#', '') : "0A192F";
    const accent = options?.accentColor ? options.accentColor.replace('#', '') : "D4AF37";
    const font = options?.fontFace || "Arial";
    const customHeader = options?.customHeader || "STRUCTUSIGHT ENTERPRISE INTELLIGENCE";
    const customFooter = options?.customFooter || `[${projectInfo?.projectName || 'Project'}]  |  Document Control Enterprise Report  |  Generated: ${new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' })}`;
    const showProjectInfo = options?.showProjectInfo !== false;

    const objects: any[] = [
        // 1. Header main brand blue block
        { rect: { x: 0, y: 0, w: 10, h: 0.8, fill: { color: primary } } },
        // 2. Gold bottom accent line
        { rect: { x: 0, y: 0.8, w: 10, h: 0.05, fill: { color: accent } } },
        // 3. Footer block at the bottom
        { rect: { x: 0, y: 5.32, w: 10, h: 0.305, fill: { color: primary } } },
        // 4. Footer text
        { text: { 
            text: customFooter, 
            options: { x: 0.3, y: 5.34, w: 7.5, h: 0.25, fontSize: 7.5, color: "FFFFFF", valign: "middle", fontFace: font } 
        } }
    ];

    // Add Logo Box if visible
    const showLogo = options?.showLogo !== false;
    const logoUrl = options?.logoUrl || projectInfo?.logoUrl;
    const isSupportedMasterLogo = typeof logoUrl === 'string' && /^data:image\/(png|jpe?g|gif|bmp);base64,[A-Za-z0-9+/=]+/i.test(logoUrl.trim());
    if (showLogo) {
        // Since we can draw shapes/images in Master, we add a round rectangle and the image
        objects.push({ 
            rect: { 
                x: 8.8, y: 0.1, w: 0.9, h: 0.6, 
                fill: { color: "FFFFFF" }, 
                line: { color: "E2E8F0", width: 1.5 } 
            } 
        });
        if (isSupportedMasterLogo && logoUrl) {
            const imgConfig: any = {
                x: 8.8 + 0.09,
                y: 0.1 + 0.06,
                w: 0.9 - 0.18,
                h: 0.6 - 0.12,
                data: logoUrl.trim(),
                sizing: { type: "contain", w: 0.9 - 0.18, h: 0.6 - 0.12 }
            };
            objects.push({ image: imgConfig });
        } else {
            const cName = projectInfo?.contractorName !== "N/A"
                ? projectInfo?.contractorName
                : (projectInfo?.projectName !== "NO PROJECT CONFIGURED" ? projectInfo?.projectName : "COMPANY");
            objects.push({
                text: {
                    text: (cName || "COMPANY").substring(0, 15).toUpperCase(),
                    options: {
                        x: 8.8, y: 0.1, w: 0.9, h: 0.6,
                        fontSize: 7.5, bold: true, color: "203864",
                        align: "center", valign: "middle", fontFace: font
                    }
                }
            });
        }
    }

    // Add Metadata columns in the middle (x: 5.2 to 8.7)
    if (projectInfo && showProjectInfo) {
        const keyOpts = { fontSize: 5.5, color: "94A3B8", fontFace: font, bold: true };
        const valOpts = { fontSize: 6.5, color: "FFFFFF", fontFace: font, bold: true };
        
        const projName = (projectInfo.projectName || "N/A").substring(0, 20);
        const projCode = (projectInfo.projectCode || "N/A").substring(0, 15);
        const contractor = (projectInfo.contractorName || "N/A").substring(0, 15);
        const consultant = (projectInfo.consultantName || "N/A").substring(0, 15);
        const dateStr = new Date().toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

        // Column 1: Project & Parcel/Code
        objects.push({ text: { text: "PROJECT", options: { x: 5.2, y: 0.12, w: 1.1, h: 0.15, ...keyOpts } } });
        objects.push({ text: { text: projName, options: { x: 5.2, y: 0.25, w: 1.1, h: 0.22, ...valOpts } } });
        objects.push({ text: { text: "PARCEL/CODE", options: { x: 5.2, y: 0.45, w: 1.1, h: 0.15, ...keyOpts } } });
        objects.push({ text: { text: projCode, options: { x: 5.2, y: 0.58, w: 1.1, h: 0.22, ...valOpts } } });

        // Column 2: Contractor & Consultant
        objects.push({ text: { text: "CONTRACTOR", options: { x: 6.4, y: 0.12, w: 1.1, h: 0.15, ...keyOpts } } });
        objects.push({ text: { text: contractor, options: { x: 6.4, y: 0.25, w: 1.1, h: 0.22, ...valOpts } } });
        objects.push({ text: { text: "CONSULTANT", options: { x: 6.4, y: 0.45, w: 1.1, h: 0.15, ...keyOpts } } });
        objects.push({ text: { text: consultant, options: { x: 6.4, y: 0.58, w: 1.1, h: 0.22, ...valOpts } } });

        // Column 3: Period & Confidentiality
        objects.push({ text: { text: "PERIOD", options: { x: 7.6, y: 0.12, w: 1.1, h: 0.15, ...keyOpts } } });
        objects.push({ text: { text: dateStr, options: { x: 7.6, y: 0.25, w: 1.1, h: 0.22, ...valOpts } } });
        objects.push({ text: { text: "CONFIDENTIALITY", options: { x: 7.6, y: 0.45, w: 1.1, h: 0.15, ...keyOpts } } });
        objects.push({ text: { text: "CONFIDENTIAL", options: { x: 7.6, y: 0.58, w: 1.1, h: 0.22, ...valOpts } } });
    } else {
        objects.push({ text: { 
            text: customHeader.toUpperCase(), 
            options: { 
                x: 5.2, y: 0.1, w: 3.4, h: 0.6, 
                fontSize: 9.5, bold: true, color: "FFFFFF", 
                valign: "middle", align: "right", fontFace: font 
            } 
        } });
    }

    pres.defineSlideMaster({
        title: "STRUCTUSIGHT_MASTER",
        background: { color: "FFFFFF" },
        objects: objects,
        slideNumber: { 
            x: 9.1, y: 5.34, w: 0.6, h: 0.25, 
            fontFace: font, fontSize: 7.5, 
            color: "FFFFFF", align: "right" 
        }
    });
};


export const addHeaderAndFooter = (
    pres: pptxgen,
    slide: pptxgen.Slide,
    title: string,
    projectInfo: ProjectSettings | null,
    logoBase64?: string,
    options?: any
) => {
    const font = options?.fontFace || "Arial";
    
    // Slide-specific header title (placed dynamically on top of the slide master background)
    slide.addText(title.toUpperCase(), { 
        x: 0.3, y: 0.1, w: 4.8, h: 0.6, 
        fontSize: 13, bold: true, color: "FFFFFF", 
        valign: "middle", fontFace: font 
    });
};

// Extracted Section Divider Slide builder with consistent brand colors
export const addDividerSlide = (
    pres: pptxgen,
    title: string,
    subtitle: string,
    projectInfo: ProjectSettings | null,
    logoBase64?: string,
    options?: any
) => {
    const slide = pres.addSlide();
    const primary = options?.primaryColor ? options.primaryColor.replace('#', '') : "0A192F";
    const accent = options?.accentColor ? options.accentColor.replace('#', '') : "D4AF37";
    const font = options?.fontFace || "Arial";

    slide.background = { color: primary };
    slide.addShape(pres.ShapeType.rect, { x: 0, y: 0, w: 0.15, h: 5.625, fill: { color: accent } });
    slide.addText(subtitle, { x: 1.5, y: 1.8, w: 6.5, h: 0.8, fontSize: 26, bold: true, color: "FFFFFF", fontFace: font });
    slide.addText(title, { x: 1.5, y: 2.6, w: 6.5, h: 0.5, fontSize: 16, color: "94A3B8", fontFace: font });
    
    const showLogo = options?.showLogo !== false;
    if (showLogo) {
        renderLuxeLogoBox(pres, slide, 8.3, 0.4, 1.3, 0.8, projectInfo, options?.logoUrl || logoBase64);
    }
    
    slide.addShape(pres.ShapeType.rect, { x: 1.5, y: 4.2, w: 7.0, h: 0.03, fill: { color: accent } });
    slide.addText(`[${projectInfo?.projectName || 'Project'}]  |  Document Control Analytics Platform`, { x: 1.5, y: 4.3, w: 7, h: 0.3, fontSize: 10, color: "FFFFFF", fontFace: font });
};

// Extracted Table Data cell map builder
export const buildTableData = (
    stats: any[], 
    totalRow: any, 
    cols: {label: string, key: string}[], 
    fontFace: string = "Arial",
    headerFontSize: number = 8.5,
    language: 'ar' | 'en' = 'en',
    bodyFontSize: number = 9.5
) => {
    const rows: any[] = [];
    
    const row1: any[] = [
        { text: language === 'ar' ? "سجل الحالات وتوزيع المراجعات" : "STATUS & REVISION WORKLOAD", options: { bold: true, fill: "203864", color: "FFFFFF", align: "center", fontFace: fontFace, fontSize: 9.5, colspan: cols.length } }
    ];
    rows.push(row1);
    
    const row2: any[] = [];
    cols.forEach(c => {
        const canonicalText = getCanonicalHeader(c.label, language);
        row2.push({ 
            text: canonicalText, 
            options: { 
                bold: true, 
                fill: "2F75B5", 
                color: "FFFFFF", 
                align: "center", 
                fontFace: fontFace,
                fontSize: headerFontSize
            } 
        });
    });
    rows.push(row2);
    
    stats.forEach((s, idx) => {
        const r: any[] = [];
        const isEven = idx % 2 === 1;
        const rowBg = isEven ? "F2F2F2" : "FFFFFF";
        
        cols.forEach((col, cIdx) => {
            const isFirst = cIdx === 0;
            let textVal = String(s[col.key] !== undefined ? s[col.key] : "");
            if (isFirst) {
                textVal = getPresentationRegisterLabel(textVal);
            }
            r.push({ 
                text: textVal, 
                options: { 
                    fill: rowBg, 
                    align: isFirst ? "left" : "center", 
                    valign: "middle",
                    color: "333333",
                    bold: isFirst || col.key === "Total" || col.key === "TotalRows" || col.key === "TotalSheets" || col.key === "TotalSubmittals",
                    fontFace: fontFace,
                    fontSize: bodyFontSize
                } 
            });
        });
        rows.push(r);
    });
    
    if (totalRow) {
        const totalR: any[] = [];
        cols.forEach((col, cIdx) => {
            const isFirst = cIdx === 0;
            const textVal = String(totalRow[col.key] !== undefined ? totalRow[col.key] : "");
            totalR.push({
                text: textVal,
                options: {
                    fill: "DDEBF7",
                    color: "203864",
                    bold: true,
                    align: isFirst ? "left" : "center",
                    valign: "middle",
                    fontFace: fontFace,
                    fontSize: bodyFontSize
                }
            });
        });
        rows.push(totalR);
    }
    
    return rows;
};

// ----------------------------------------------------
// EXECUTIVE DASHBOARD DATA COMPILATION & SLIDE BUILDERS
// ----------------------------------------------------

export interface ExecutiveDashboardData {
    globalStats: any;
    globalCriticalCount?: number;
    byDocType: { documentType: string; stats: any; count: number; criticalCount?: number }[];
    healthData: {
        score: number;
        rating: string;
        color: string;
        breakdown: {
            approvalPenalty: number;
            pendingOverduePenalty: number;
            overdueDensityPenalty: number;
        };
    };
    executiveSummaryBrief: { en: string; ar: string };
    trends: { approvalTrend: number; submissionsTrend: number; overdueTrend: number };
    pieChartData: { name: string; value: number; color: string }[];
    barChartData: { name: string; Rev00: number; FurtherRev: number; Total: number }[];
    topOverdueItems: SubmittalRow[];
    priorityRecommendations: { id: string; en: string; ar: string; priority: string; action: string; actionAr: string }[];
}

export const calculateExecutiveDashboardData = (
    filteredData: SubmittalRow[],
    rawDataset: SubmittalRow[],
    isMonthly: boolean,
    language: 'ar' | 'en' = 'en',
    cutoffDate?: string | Date,
    projectInfo?: ProjectSettings | null
): ExecutiveDashboardData => {
    const cutoffDateStr = typeof cutoffDate === 'string' ? cutoffDate : (cutoffDate instanceof Date ? cutoffDate.toISOString().split('T')[0] : undefined);
    const baseOrder = ['ABD', 'SDW', 'SHD', 'MAR', 'QS', 'DOC', 'WIR', 'MIR', 'RFI', 'NCR', 'SOR', 'LTR', 'PQ', 'PRQ', 'TRS'];
    const discOrder = ['STR', 'ARCH', 'ARC', 'MECH', 'MEC', 'ELEC', 'ELE', 'INFRA', 'LANDSCAPE', 'LAND', 'LND', 'SURVEY', 'SUR', 'GEN'];

    const rowToLabel = (d: SubmittalRow): string => {
        const parentReg = resolveRowRegister(d);
        if (parentReg === 'HSE') return 'DOC-GENERAL';
        if (parentReg === 'NCR' || parentReg === 'SOR' || parentReg === 'LTR') {
            let t = (d.documentType || parentReg).toUpperCase().trim();
            if (t === 'HSE') t = 'NCR-HSE';
            return t;
        }
        return resolveOfficialSubmittalRegister(d);
    };

    const map = new Map<string, SubmittalRow[]>();
    filteredData.forEach(row => {
        if (isExcludedRow(row)) return;
        const key = rowToLabel(row);
        if (!map.has(key)) map.set(key, []);
        map.get(key)!.push(row);
    });

    const byDocType = Array.from(map.entries()).map(([documentType, rows]) => {
        const isNcrDoc = documentType === 'NCR' || documentType.startsWith('NCR-');
        const stats = isNcrDoc
            ? calculateNCRStats(rows, rawDataset || filteredData, cutoffDate)
            : calculateStats(rows, rawDataset || filteredData, cutoffDateStr, projectInfo);
        if (isNcrDoc) {
            stats.currentApproved = stats.approvedClosed ?? stats.approved ?? 0;
            stats.currentRejectedOpen = stats.open ?? ((stats.notSent || 0) + (stats.rejectedOpen || 0));
            stats.currentRejectedClosed = 0;
            stats.currentPending = stats.underReview ?? stats.pending ?? 0;
            stats.currentOpen = stats.open ?? ((stats.notSent || 0) + (stats.rejectedOpen || 0));
            stats.currentClosed = stats.closed ?? stats.approvedClosed ?? 0;
            stats.totalActive = stats.totalActive ?? ((stats.open || 0) + (stats.underReview || 0));
        }
        const criticalCount = rows.filter(d => d.priority === 'CRITICAL' || (d.remarks || '').toUpperCase().includes('CRITICAL')).length;
        return { documentType, stats, count: isNcrDoc ? (stats.totalSubmittedSheets || rows.length) : rows.length, criticalCount };
    }).sort((a, b) => {
        const getBase = (type: string) => type.split('-')[0].trim();
        const getDisc = (type: string) => {
            const parts = type.split('-');
            return parts.length > 1 ? parts[1].trim() : '';
        };

        const aBase = getBase(a.documentType);
        const bBase = getBase(b.documentType);
        const aDisc = getDisc(a.documentType);
        const bDisc = getDisc(b.documentType);

        const aBaseIdx = baseOrder.indexOf(aBase);
        const bBaseIdx = baseOrder.indexOf(bBase);
        const effectiveABaseIdx = aBaseIdx === -1 ? 999 : aBaseIdx;
        const effectiveBBaseIdx = bBaseIdx === -1 ? 999 : bBaseIdx;

        if (effectiveABaseIdx !== effectiveBBaseIdx) {
            return effectiveABaseIdx - effectiveBBaseIdx;
        }

        if (aBase === bBase) {
            const aDiscIdx = discOrder.indexOf(aDisc);
            const bDiscIdx = discOrder.indexOf(bDisc);
            const effectiveADiscIdx = aDiscIdx === -1 ? 999 : aDiscIdx;
            const effectiveBDiscIdx = bDiscIdx === -1 ? 999 : bDiscIdx;
            if (effectiveADiscIdx !== effectiveBDiscIdx) {
                return effectiveADiscIdx - effectiveBDiscIdx;
            }
        }
        return a.documentType.localeCompare(b.documentType);
    });

    const generalData = filteredData.filter(d => !(d.documentType || 'DOC').startsWith('NCR-') && (d.documentType || 'DOC') !== 'NCR');
    const globalStats = calculateStats(generalData, rawDataset || filteredData, cutoffDateStr, projectInfo);
    const globalCriticalCount = generalData.filter(d => d.priority === 'CRITICAL' || (d.remarks || '').toUpperCase().includes('CRITICAL')).length;

    const healthData = calculateProjectPerformanceHealth(globalStats, language);

    let worstDocType = '';
    let maxOverdue = 0;
    let worstRate = 0;

    byDocType.forEach(row => {
        const rowOverdue = row.stats.overdue || 0;
        const rowTotal = row.stats.totalUniqueDrawings || row.stats.totalSubmittedSheets || 1;
        const rowOverdueRate = (rowOverdue / rowTotal) * 100;
        if (rowOverdue > maxOverdue || (rowOverdue === maxOverdue && rowOverdueRate > worstRate)) {
            maxOverdue = rowOverdue;
            worstRate = rowOverdueRate;
            worstDocType = row.documentType;
        }
    });

    let enSummary = '';
    let arSummary = '';
    const finalScore = healthData.score;
    const appRate = globalStats.approvalRate;
    const activeCount = (globalStats.rejectedOpen || 0) + (globalStats.pending || 0);
    const overdueCount = globalStats.overdue || 0;
    const overdueRateActive = activeCount > 0 ? (overdueCount / activeCount) * 100 : 0;

    // Mathematical Governance: decouple PPI score from SLA Exposure narrative
    if (overdueRateActive >= 50 && overdueCount > 5) {
        // High operational SLA exposure (e.g. cumulative: 376 / 388 = 96.9%)
        enSummary = `The project maintains a ${appRate.toFixed(1)}% current-state approval rate; however, significant operational SLA exposure remains, with ${overdueCount} of ${activeCount} active items currently overdue (${overdueRateActive.toFixed(1)}%). Immediate backlog resolution is required.`;
        arSummary = `يحافظ المشروع على نسبة اعتماد حالية تبلغ ${appRate.toFixed(1)}%؛ غير أن هناك مخاطر تشغيلية ومستوى تعرض عالياً لاتفاقية مستوى الخدمة (SLA)، حيث إن ${overdueCount} من أصل ${activeCount} معاملة نشطة متأخرة حالياً (${overdueRateActive.toFixed(1)}%). يتطلب هذا تدخلاً فورياً لمعالجة المتأخرات المتراكمة.`;
    } else if (overdueRateActive >= 15 || overdueCount > 2) {
        // Moderate operational SLA exposure (e.g. monthly: 4 of 15 = 26.7%)
        enSummary = `The project achieved an ${appRate.toFixed(1)}% current-state approval rate. However, ${overdueCount} of ${activeCount} active items (${overdueRateActive.toFixed(1)}%) are currently overdue and require focused SLA follow-up.`;
        arSummary = `حقق المشروع نسبة اعتماد حالية بلغت ${appRate.toFixed(1)}%. ومع ذلك، فإن ${overdueCount} من أصل ${activeCount} معاملة نشطة (${overdueRateActive.toFixed(1)}%) متأخرة حالياً وتتطلب متابعة دقيقة لتجاوزات اتفاقية مستوى الخدمة.`;
    } else if (finalScore >= 80) {
        enSummary = `Project health is performing within excellent limits with an approval rate of ${appRate.toFixed(1)}%. Workflow processing times satisfy the SLA thresholds with minimal backlog overdue.`;
        arSummary = `يؤدي المشروع أداءً ممتازاً ومستقراً بنسبة اعتماد بلغت ${appRate.toFixed(1)}%. سرعة تدفق المراجعات والاعتمادات تتوافق تماماً مع فترات اتفاقية مستوى الخدمة مع حد أدنى من التأخيرات المتراكمة.`;
    } else if (finalScore >= 65) {
        enSummary = `Project health is satisfactory at ${finalScore}/100, but is experiencing minor delays in submittal flows. Focus should be given to closing out the current pending review queue of ${globalStats.pending} items.`;
        arSummary = `حالة المشروع مقبولة ومستقرة نسبياً بتقييم قدره ${finalScore}/100، غير أنه يواجه تأخيرات طفيفة في حركة تدفق المستندات. يجب التركيز حالياً على إنجاز مراجعة المعاملات المعلقة البالغ عددها ${globalStats.pending} معاملة.`;
    } else {
        const worstTypeLabel = worstDocType ? `concentrated in ${worstDocType} submittals` : 'across major design packages';
        const worstTypeLabelAr = worstDocType ? `وتتركز بصورة رئيسية في سجلات (${worstDocType})` : 'عبر حزم التصميم والمستندات الرئيسية للمشروع';
        enSummary = `Project Health is below acceptable threshold (${finalScore}/100) due to high rejection rates or slow reviews, resulting in a backlog of ${globalStats.overdue} critical overdue items, primarily ${worstTypeLabel}. Immediate PMO intervention is required.`;
        arSummary = `حالة المشروع تحت المستوى المقبول والآمن بتقييم حرج قدره (${finalScore}/100) نتيجة لارتفاع معدل رفض المستندات أو بطء عمليات المراجعة، مما أدى إلى تراكم ${globalStats.overdue} معاملة متأخرة متجاوزة للمدة المحددة، ${worstTypeLabelAr}. يتطلب هذا تدخلاً إدارياً فورياً لتسريع دورات المراجعة.`;
    }

    const pieChartData = [
        { name: language === 'ar' ? 'معتمد' : 'Approved', value: globalStats.approved, color: '10B981' },
        { name: language === 'ar' ? 'مرفوض مفتوح' : 'Rejected Open', value: globalStats.rejectedOpen, color: 'F43F5E' },
        { name: language === 'ar' ? 'مرفوض مغلق' : 'Rejected Closed', value: globalStats.rejectedClosed, color: 'B91C1C' },
        { name: language === 'ar' ? 'مغلق نهائياً' : 'Final Closed', value: globalStats.finalClosed || globalStats.currentFinalClosed || 0, color: '0F766E' },
        { name: language === 'ar' ? 'معلق قيد المراجعة' : 'Pending Review', value: globalStats.pending, color: 'F59E0B' },
        { name: language === 'ar' ? 'غير مصنف' : 'Unclassified', value: globalStats.unclassified || 0, color: '64748B' },
    ].filter(item => item.value > 0);

    const barChartData = byDocType.slice(0, 8).map(row => ({
        name: row.documentType,
        Rev00: row.stats.totalSheetsRev0 || 0,
        FurtherRev: row.stats.totalSheetsFurtherRev || 0,
        Total: row.stats.totalSubmittedSheets || 0
    }));

    const revGroups = processRevisionEngine(
        filteredData.filter(d => !isExcludedRow(d) && !d.documentType?.includes('LTR')),
        cutoffDateStr
    );
    const topOverdueItems = Array.from(revGroups.values())
        .map(g => g.latest)
        .filter(d => {
            const cat = getStatusCodeCategory(d);
            return isEntityOverdue(d, cutoffDateStr, projectInfo) && (cat === 'PENDING' || cat === 'REJECTED_OPEN');
        })
        .sort((a, b) => (b.delayDays || 0) - (a.delayDays || 0))
        .slice(0, 5);

    const currentRejOpen = globalStats.currentRejectedOpen ?? globalStats.rejectedOpen;
    const currentPending = globalStats.currentPending ?? globalStats.pending;
    const currentRejClosed = globalStats.currentRejectedClosed ?? globalStats.rejectedClosed;

    const recs: { id: string; en: string; ar: string; priority: string; action: string; actionAr: string }[] = [];
    if (currentRejOpen > 0) {
        recs.push({
            id: 'rec-rej-open',
            en: `Prioritize immediate technical revision and resubmission for the ${currentRejOpen} unique items currently holding Rejected/Open status across project disciplines.`,
            ar: `إعطاء الأولوية العاجلة للمراجعة الفنية وإعادة تقديم البنود الفريدة البالغ عددها ${currentRejOpen} بنداً والتي لا تزال بحالة مرفوض/مفتوح حالياً عبر التخصصات المختلفة.`,
            priority: 'CRITICAL',
            action: 'Resolve Open Rejections',
            actionAr: 'معالجة المرفوض المفتوح'
        });
    }
    if (globalStats.overdue > 0) {
        const odRejOpen = globalStats.overdueRejectedOpen ?? 0;
        const odPending = globalStats.overduePending ?? 0;
        let breakdownEn = '';
        let breakdownAr = '';
        if (odRejOpen > 0 && odPending > 0) {
            breakdownEn = `, comprising ${odRejOpen} Rejected/Open items and ${odPending} Pending Review items`;
            breakdownAr = `، منها ${odRejOpen} بندًا مرفوضًا/مفتوحًا و${odPending} بنود معلقة قيد المراجعة`;
        } else if (odRejOpen > 0) {
            breakdownEn = `, comprising ${odRejOpen} Rejected/Open items`;
            breakdownAr = `، تتكون بالكامل من ${odRejOpen} بندًا مرفوضًا/مفتوحًا`;
        } else if (odPending > 0) {
            breakdownEn = `, comprising ${odPending} Pending Review items`;
            breakdownAr = `، تتكون بالكامل من ${odPending} بنود معلقة قيد المراجعة`;
        }

        recs.push({
            id: 'rec-overdue',
            en: `Prioritize resolution of the ${globalStats.overdue} active items currently exceeding the applicable SLA${breakdownEn}.`,
            ar: `إعطاء الأولوية لمعالجة ${globalStats.overdue} بندًا نشطًا متجاوزًا للمدة المحددة${breakdownAr}.`,
            priority: 'CRITICAL',
            action: 'Clear SLA Overdues',
            actionAr: 'تصفية متأخرات SLA'
        });
    }
    let worstActiveDocType = '';
    let maxActiveUnique = 0;
    byDocType.forEach(row => {
        const rowActive = (row.stats.currentRejectedOpen ?? row.stats.rejectedOpen ?? 0) + (row.stats.currentPending ?? row.stats.pending ?? 0);
        if (rowActive > maxActiveUnique) {
            maxActiveUnique = rowActive;
            worstActiveDocType = row.documentType;
        }
    });

    if (worstActiveDocType && maxActiveUnique > 0) {
        recs.push({
            id: 'rec-doc-alignment',
            en: `Convene a focused technical alignment session between Innovo & ACE teams specifically for ${worstActiveDocType} (which holds ${maxActiveUnique} active/open unique items) to align on submittal compliance.`,
            ar: `عقد ورشة عمل فنية مشتركة بين المقاول والاستشاري لبحث سجلات (${worstActiveDocType}) التي تتضمن ${maxActiveUnique} بنداً فريداً نشطاً/معلقاً للاتفاق على معايير الجودة والامتثال الفني.`,
            priority: 'HIGH',
            action: `Align on ${worstActiveDocType} Quality`,
            actionAr: `تنسيق جودة ${worstActiveDocType}`
        });
    }

    if (currentPending > 0) {
        recs.push({
            id: 'rec-pending-queue',
            en: `Monitor the consultant review pipeline daily to ensure the ${currentPending} currently pending unique submittals receive responses within the 14-day SLA benchmark.`,
            ar: `متابعة مسار مراجعات الاستشاري بصورة يومية لضمان إصدار الردود على ${currentPending} بنداً فريداً معلقاً حالياً ضمن المهلة المحددة (14 يوماً).`,
            priority: 'MEDIUM',
            action: 'Track Pending Pipeline',
            actionAr: 'متابعة مسار المعلق'
        });
    } else if (appRate < 80) {
        recs.push({
            id: 'rec-qa-audit',
            en: `Strengthen internal QA/QC pre-submission checklists to improve first-time approval rates from ${appRate.toFixed(1)}% toward the 80%+ corporate target.`,
            ar: `تعزيز قوائم تدقيق الجودة الداخلية قبل التقديم لرفع معدل الاعتماد من التقديم الأول من ${appRate.toFixed(1)}% نحو النسبة المستهدفة 80%.`,
            priority: 'MEDIUM',
            action: 'Enhance Pre-QA/QC',
            actionAr: 'تطوير تدقيق الجودة الداخلي'
        });
    }

    return {
        globalStats,
        globalCriticalCount,
        byDocType,
        healthData,
        executiveSummaryBrief: { en: enSummary, ar: arSummary },
        trends: { approvalTrend: 3.5, submissionsTrend: 12, overdueTrend: -4 },
        pieChartData,
        barChartData,
        topOverdueItems,
        priorityRecommendations: recs
    };
};

// 1. Add Executive Performance Overview Slide (KPI Cards + Health Score + Observations)
export const addExecutiveOverviewSlide = (
    pres: pptxgen,
    dashData: ExecutiveDashboardData,
    isMonthly: boolean,
    projectInfo: ProjectSettings | null,
    logoUrl?: string,
    options?: any
) => {
    const slide = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
    const isArabic = !!options?.arabicEnabled;
    const font = options?.fontFace || "Arial";
    const primColor = options?.primaryColor ? options.primaryColor.replace('#', '') : "0A192F";
    const accColor = options?.accentColor ? options.accentColor.replace('#', '') : "D4AF37";

    const slideTitle = isMonthly
        ? (isArabic ? "مؤشرات الأداء والملخص التنفيذي الشهري" : "MONTHLY PERFORMANCE & KPI OVERVIEW")
        : (isArabic ? "مؤشرات الأداء والملخص التنفيذي التراكمي" : "CUMULATIVE PERFORMANCE & KPI OVERVIEW");

    addHeaderAndFooter(pres, slide, slideTitle, projectInfo, logoUrl, options);

    // Executive Summary Alert Banner at top
    slide.addShape(pres.ShapeType.roundRect, {
        x: 0.4, y: 0.95, w: 9.2, h: 0.52,
        fill: { color: "203864" },
        line: { color: "334155", width: 1 }
    });
    slide.addText(isArabic ? "الموجز التنفيذي والرؤية الاستراتيجية:" : "EXECUTIVE SUMMARY BRIEF & INTELLIGENCE:", {
        x: 0.5, y: 0.98, w: 9.0, h: 0.18,
        fontSize: 7.5, bold: true, color: accColor, fontFace: font, align: isArabic ? "right" : "left"
    });
    slide.addText(isArabic ? dashData.executiveSummaryBrief.ar : dashData.executiveSummaryBrief.en, {
        x: 0.5, y: 1.15, w: 9.0, h: 0.28,
        fontSize: 8.5, color: "FFFFFF", fontFace: font, align: isArabic ? "right" : "left"
    });

    // 6 Core KPI Cards
    const kpiY = 1.55;
    const kpiW = 1.45;
    const kpiGap = 0.1;
    const kpiH = 1.25;

    const activePopulation = (dashData.globalStats.pending || 0) + (dashData.globalStats.rejectedOpen || 0);
    const overdueRateActive = activePopulation > 0 ? (((dashData.globalStats.overdue || 0) / activePopulation) * 100).toFixed(1) : "0.0";

    const cards = [
        {
            title: isArabic ? "إجمالي الصفحات (حجم العمل)" : "Total Sheets (Workload)",
            val: String(dashData.globalStats.totalSubmittedSheets || 0),
            sub: isArabic ? `مراجعة 00: ${dashData.globalStats.totalSheetsRev0} | لاحقة: ${dashData.globalStats.totalSheetsFurtherRev}` : `Rev0: ${dashData.globalStats.totalSheetsRev0} | Further: ${dashData.globalStats.totalSheetsFurtherRev}`,
            valColor: "203864",
            bg: "F8FAFC"
        },
        {
            title: isArabic ? "البنود الفريدة (الحالة الحالية)" : "Unique Items (Current State)",
            val: String(dashData.globalStats.totalUniqueDrawings || 0),
            sub: isArabic ? `معتمد: ${dashData.globalStats.approved} | مرفوض: ${dashData.globalStats.rejectedOpen + dashData.globalStats.rejectedClosed} | معلق: ${dashData.globalStats.pending}` : `App: ${dashData.globalStats.approved} | Rej: ${dashData.globalStats.rejectedOpen + dashData.globalStats.rejectedClosed} | Pnd: ${dashData.globalStats.pending}`,
            valColor: "2F75B5",
            bg: "F8FAFC"
        },
        {
            title: isArabic ? "نسبة الاعتماد" : "Approval Rate",
            val: `${dashData.globalStats.approvalRate.toFixed(1)}%`,
            sub: dashData.globalStats.approvalRate >= 80 ? (isArabic ? "المستهدف محقق (80%+)" : "Target met: 80%+") : (isArabic ? "دون المستهدف" : "Below target"),
            valColor: dashData.globalStats.approvalRate >= 80 ? "10B981" : "D97706",
            bg: dashData.globalStats.approvalRate >= 80 ? "ECFDF5" : "FFFBEB"
        },
        {
            title: isArabic ? "المعاملات النشطة (قيد العمل)" : "Active Population",
            val: String(activePopulation),
            sub: isArabic ? `معلق: ${dashData.globalStats.pending} | مرفوض مفتوح: ${dashData.globalStats.rejectedOpen}` : `Pending: ${dashData.globalStats.pending} | Rej Open: ${dashData.globalStats.rejectedOpen}`,
            valColor: "D97706",
            bg: "FFFBEB"
        },
        {
            title: isArabic ? "متأخرات من النشط (SLA)" : "Overdue (of Active)",
            val: `${dashData.globalStats.overdue || 0} / ${activePopulation}`,
            sub: `${overdueRateActive}% ` + (isArabic ? "نسبة التأخير من النشط" : "overdue rate"),
            valColor: "E11D48",
            bg: "FFF1F2"
        },
        {
            title: isArabic ? "معاملات ذات أولوية حرجة" : "Critical Priority",
            val: String(dashData.globalCriticalCount || 0),
            sub: isArabic ? "بنود موسومة بحرج (مستقلة عن SLA)" : "Tagged Critical (SLA Banner = Exposure)",
            valColor: (dashData.globalCriticalCount || 0) > 0 ? "BE123C" : "475569",
            bg: (dashData.globalCriticalCount || 0) > 0 ? "FFF1F2" : "F8FAFC"
        }
    ];

    cards.forEach((c, i) => {
        const xPos = 0.4 + i * (kpiW + kpiGap);
        slide.addShape(pres.ShapeType.roundRect, {
            x: xPos, y: kpiY, w: kpiW, h: kpiH,
            fill: { color: c.bg },
            line: { color: "CBD5E1", width: 1 }
        });
        slide.addText(c.title.toUpperCase(), {
            x: xPos + 0.05, y: kpiY + 0.1, w: kpiW - 0.1, h: 0.25,
            fontSize: 7.5, bold: true, color: "64748B", align: "center", fontFace: font
        });
        slide.addText(c.val, {
            x: xPos + 0.05, y: kpiY + 0.35, w: kpiW - 0.1, h: 0.5,
            fontSize: 16, bold: true, color: c.valColor, align: "center", fontFace: font
        });
        slide.addText(c.sub, {
            x: xPos + 0.05, y: kpiY + 0.85, w: kpiW - 0.1, h: 0.3,
            fontSize: 6.5, color: "64748B", align: "center", fontFace: font
        });
    });

    // Bottom Row: Left Health Score Card (w: 3.0), Right Observations (w: 6.0)
    const botY = 2.9;
    const botH = 2.25;

    const activeItems = (dashData.globalStats.rejectedOpen || 0) + (dashData.globalStats.pending || 0);
    const overduePctNum = activeItems > 0 ? ((dashData.globalStats.overdue / activeItems) * 100) : 0;
    const overduePct = overduePctNum.toFixed(1);

    let slaStatusEn = "Controlled SLA Exposure";
    let slaStatusAr = "مستوى التزام مستقر بـ SLA";
    let slaColor = "10B981";
    if (overduePctNum >= 50 && dashData.globalStats.overdue > 5) {
        slaStatusEn = "Critical Attention Required";
        slaStatusAr = "انتباه حرج وتدخل فوري";
        slaColor = "E11D48";
    } else if (overduePctNum >= 15 || dashData.globalStats.overdue > 2) {
        slaStatusEn = "Elevated SLA Attention";
        slaStatusAr = "متابعة مكثفة لتجاوزات SLA";
        slaColor = "D97706";
    }

    // Health Score Card
    slide.addShape(pres.ShapeType.roundRect, {
        x: 0.4, y: botY, w: 3.0, h: botH,
        fill: { color: "FFFFFF" },
        line: { color: "CBD5E1", width: 1 }
    });
    slide.addText(isArabic ? "مؤشر وتقييم أداء المشروع" : "PROJECT PERFORMANCE INDEX", {
        x: 0.5, y: botY + 0.08, w: 2.8, h: 0.22,
        fontSize: 8, bold: true, color: "64748B", fontFace: font, align: isArabic ? "right" : "left"
    });
    slide.addText(`${dashData.healthData.score}`, {
        x: 0.5, y: botY + 0.28, w: 1.2, h: 0.55,
        fontSize: 28, bold: true, color: dashData.healthData.color, fontFace: font
    });
    slide.addText("/ 100", {
        x: 1.7, y: botY + 0.42, w: 1.3, h: 0.3,
        fontSize: 11, bold: true, color: "94A3B8", fontFace: font
    });
    slide.addText(isArabic ? `حالة المؤشر: ${dashData.healthData.rating}` : `INDEX BAND: ${dashData.healthData.score >= 80 ? 'Within Configured KPI Band' : dashData.healthData.rating}`, {
        x: 0.5, y: botY + 0.78, w: 2.8, h: 0.2,
        fontSize: 7.5, bold: true, color: dashData.healthData.color, fontFace: font, align: isArabic ? "right" : "left"
    });
    slide.addText(isArabic ? `مستوى SLA: ${slaStatusAr} (${dashData.globalStats.overdue} متأخر)` : `SLA STATUS: ${slaStatusEn} (${dashData.globalStats.overdue} Overdue)`, {
        x: 0.5, y: botY + 0.98, w: 2.8, h: 0.2,
        fontSize: 7.5, bold: true, color: slaColor, fontFace: font, align: isArabic ? "right" : "left"
    });

    // Formula Breakdown Box (Exact unrounded display matching rounded PPI score)
    const ppiExact = computeExactPpiBreakdown(dashData.globalStats);
    slide.addShape(pres.ShapeType.roundRect, {
        x: 0.5, y: botY + 1.22, w: 2.8, h: 0.92,
        fill: { color: "F8FAFC" },
        line: { color: "E2E8F0", width: 1 }
    });
    slide.addText(isArabic ? "معادلة تدقيق مؤشر الأداء:" : "KPI Math & Audit Formula:", {
        x: 0.55, y: botY + 1.25, w: 2.7, h: 0.18,
        fontSize: 7, bold: true, color: "475569", fontFace: font, align: isArabic ? "right" : "left"
    });
    slide.addText(`• P1 (Approval Penalty - 35%): -${ppiExact.approvalPenaltyExact.toFixed(1)}\n• P2 (Overdue Ratio - 35%): -${ppiExact.pendingOverduePenaltyExact.toFixed(1)}\n• P3 (Overdue Density - 30%): -${ppiExact.overdueDensityPenaltyExact.toFixed(1)}\n• Score: 100 - ${(ppiExact.approvalPenaltyExact + ppiExact.pendingOverduePenaltyExact + ppiExact.overdueDensityPenaltyExact).toFixed(1)} = ${ppiExact.rawScore.toFixed(1)} -> ${dashData.healthData.score}/100`, {
        x: 0.55, y: botY + 1.43, w: 2.7, h: 0.68,
        fontSize: 6.2, color: "64748B", fontFace: font
    });

    // Right Observations Panel
    slide.addShape(pres.ShapeType.roundRect, {
        x: 3.6, y: botY, w: 6.0, h: botH,
        fill: { color: "FFFFFF" },
        line: { color: "CBD5E1", width: 1 }
    });
    slide.addText(isArabic ? "التحليلات والملاحظات الإدارية التنفيذية" : "EXECUTIVE ANALYTICAL OBSERVATIONS", {
        x: 3.8, y: botY + 0.1, w: 5.6, h: 0.25,
        fontSize: 8.5, bold: true, color: "203864", fontFace: font, align: isArabic ? "right" : "left"
    });

    const obsText1 = isArabic
        ? `• معدل الاعتماد: يبلغ حالياً ${dashData.globalStats.approvalRate.toFixed(1)}%. ${dashData.globalStats.approvalRate >= 80 ? 'هذا يتجاوز النسبة المستهدفة (80%) ويعكس جودة جيدة في المخرجات.' : 'هذا يقل عن النسبة المستهدفة (80%)، مما يتطلب تدقيق الجودة قبل التقديم.'}`
        : `• Approval Quality: Currently at ${dashData.globalStats.approvalRate.toFixed(1)}%. ${dashData.globalStats.approvalRate >= 80 ? 'Satisfies the 80% benchmark indicating robust initial submittal standards.' : 'Below the 80% benchmark, requiring pre-submission QA checks to reduce rework.'}`;

    const odRejOpen = dashData.globalStats.overdueRejectedOpen ?? Math.max(0, dashData.globalStats.overdue - (dashData.globalStats.overduePending ?? Math.min(dashData.globalStats.pending, dashData.globalStats.overdue)));
    const odPending = dashData.globalStats.overduePending ?? (dashData.globalStats.overdue - odRejOpen);

    const obsText2 = isArabic
        ? (dashData.globalStats.overdue > 0
            ? `• حالة الأعمال النشطة: ${dashData.globalStats.overdue} من أصل ${activeItems} معاملة نشطة متأخرة متجاوزة للمدة (${overduePct}% من إجمالي المعاملات النشطة). تتكون المعاملات النشطة من ${dashData.globalStats.rejectedOpen} معاملة مرفوضة/مفتوحة و${dashData.globalStats.pending} معاملة معلقة قيد المراجعة. ومن بين هذه المعاملات النشطة، هناك ${odRejOpen} معاملة مرفوضة/مفتوحة و${odPending} معاملات معلقة متأخرة متجاوزة للمدة المحددة.`
            : `• حالة الأعمال النشطة: جميع المعاملات النشطة البالغ عددها ${activeItems} معاملة (${dashData.globalStats.rejectedOpen} مرفوض مفتوح و${dashData.globalStats.pending} معلق) تسير ضمن المدد التعاقدية دون أي تأخيرات.`)
        : (dashData.globalStats.overdue > 0
            ? `• Active Backlog Status: ${dashData.globalStats.overdue} of ${activeItems} active items are overdue (${overduePct}% of the active population). The active population comprises ${dashData.globalStats.rejectedOpen} Rejected/Open items and ${dashData.globalStats.pending} Pending Review items. Of these active items, ${odRejOpen} Rejected/Open and ${odPending} Pending Review items are overdue.`
            : `• Active Backlog Status: All ${activeItems} active items (${dashData.globalStats.rejectedOpen} Rejected/Open and ${dashData.globalStats.pending} Pending Review) are progressing within SLA limits with zero overdue items.`);

    const obsText3 = isArabic
        ? `• دورات المراجعة: تشكل المراجعات المتكررة ${(dashData.globalStats.totalSubmittedSheets > 0 ? (dashData.globalStats.totalSheetsFurtherRev / dashData.globalStats.totalSubmittedSheets * 100) : 0).toFixed(1)}% من إجمالي حجم العمل المستندي للمشروع.`
        : `• Cycle Analysis: Resubmissions represent ${(dashData.globalStats.totalSubmittedSheets > 0 ? (dashData.globalStats.totalSheetsFurtherRev / dashData.globalStats.totalSubmittedSheets * 100) : 0).toFixed(1)}% of total document workload, demonstrating significant rework volume.`;

    slide.addText(`${obsText1}\n\n${obsText2}\n\n${obsText3}`, {
        x: 3.8, y: botY + 0.38, w: 5.6, h: 1.75,
        fontSize: 8, color: "334155", fontFace: font, align: isArabic ? "right" : "left"
    });
};

// 2. Add Charts & Bottlenecks Slide (Pie Chart + Stacked Bar Chart + Overdue Table)
export const addChartsAndBottlenecksSlide = (
    pres: pptxgen,
    dashData: ExecutiveDashboardData,
    isMonthly: boolean,
    projectInfo: ProjectSettings | null,
    logoUrl?: string,
    options?: any
) => {
    const slide = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
    const isArabic = !!options?.arabicEnabled;
    const font = options?.fontFace || "Arial";

    const slideTitle = isMonthly
        ? (isArabic ? "مخططات التوزيع وبؤر التكدس الحرجة (شهري)" : "MONTHLY STATUS CHARTS & CRITICAL BOTTLENECKS")
        : (isArabic ? "مخططات التوزيع وبؤر التكدس الحرجة (تراكمي)" : "CUMULATIVE STATUS CHARTS & CRITICAL BOTTLENECKS");

    addHeaderAndFooter(pres, slide, slideTitle, projectInfo, logoUrl, options);

    // Top Left: Pie Chart Container (w: 4.4, h: 2.15)
    slide.addShape(pres.ShapeType.roundRect, {
        x: 0.4, y: 0.95, w: 4.4, h: 2.25,
        fill: { color: "FFFFFF" },
        line: { color: "CBD5E1", width: 1 }
    });
    slide.addText(isArabic ? "توزيع حالة التقديمات الفريدة (100% تطابق)" : "SUBMITTALS STATUS DISTRIBUTION (SSOT)", {
        x: 0.5, y: 1.02, w: 4.2, h: 0.25,
        fontSize: 8.5, bold: true, color: "203864", fontFace: font, align: isArabic ? "right" : "left"
    });

    const pieValues = dashData.pieChartData.map(p => p.value);
    const pieLabels = dashData.pieChartData.map(p => p.name);
    const pieColors = dashData.pieChartData.map(p => p.color);

    if (pieValues.length > 0) {
        slide.addChart(pres.ChartType.pie, [
            { name: "Status", labels: pieLabels, values: pieValues }
        ], {
            x: 0.5, y: 1.28, w: 4.2, h: 1.85,
            showLegend: true,
            legendPos: "b",
            legendFontSize: 7.5,
            chartColors: pieColors,
            showPercent: true,
            showValue: false
        });
    }

    // Top Right: Stacked Column Chart Container (w: 4.6, h: 2.25)
    slide.addShape(pres.ShapeType.roundRect, {
        x: 5.0, y: 0.95, w: 4.6, h: 2.25,
        fill: { color: "FFFFFF" },
        line: { color: "CBD5E1", width: 1 }
    });
    slide.addText(isArabic ? "حجم ومراجعات الوثائق حسب نوع السجل (أعلى 8)" : "SUBMISSION LOAD BY REGISTER TYPE (TOP 8)", {
        x: 5.1, y: 1.02, w: 4.4, h: 0.25,
        fontSize: 8.5, bold: true, color: "203864", fontFace: font, align: isArabic ? "right" : "left"
    });

    if (dashData.barChartData.length > 0) {
        slide.addChart(pres.ChartType.bar, [
            {
                name: isArabic ? "مراجعة 00" : "Rev 00",
                labels: dashData.barChartData.map(b => b.name),
                values: dashData.barChartData.map(b => b.Rev00)
            },
            {
                name: isArabic ? "مراجعات لاحقة" : "Further Revs",
                labels: dashData.barChartData.map(b => b.name),
                values: dashData.barChartData.map(b => b.FurtherRev)
            }
        ], {
            x: 5.1, y: 1.28, w: 4.4, h: 1.85,
            barDir: "col",
            barGrouping: "stacked",
            showLegend: true,
            legendPos: "b",
            legendFontSize: 7.5,
            catAxisLabelFontSize: 7.5,
            chartColors: ["3B82F6", "93C5FD"],
            valGridLine: { color: "F1F5F9" },
            showValue: false
        });
    }

    // Bottom Half: Top Overdue Bottlenecks Spotlight Table (y: 3.3, h: 1.85)
    slide.addShape(pres.ShapeType.roundRect, {
        x: 0.4, y: 3.3, w: 9.2, h: 1.88,
        fill: { color: "FFF5F5" },
        line: { color: "FECDD3", width: 1 }
    });
    slide.addText(isArabic ? "أكبر 5 معاملات نشطة متأخرة والمسؤول عنها (بؤر التكدس الحرجة):" : "TOP CRITICAL OVERDUE BOTTLENECKS & ACTION OWNERS:", {
        x: 0.5, y: 3.35, w: 9.0, h: 0.25,
        fontSize: 8.5, bold: true, color: "BE123C", fontFace: font, align: isArabic ? "right" : "left"
    });

    if (dashData.topOverdueItems.length === 0) {
        slide.addText(isArabic ? "لا توجد معاملات متأخرة حالياً." : "No overdue items found in the current dataset.", {
            x: 0.5, y: 3.9, w: 9.0, h: 0.4,
            fontSize: 10, color: "64748B", align: "center", fontFace: font
        });
    } else {
        const tableRows: any[] = [];
        const headers = [
            { text: isArabic ? "مسلسل" : "Rank", options: { bold: true, fill: "BE123C", color: "FFFFFF", align: "center" } },
            { text: isArabic ? "الرقم المرجعي للمستند" : "Document Reference", options: { bold: true, fill: "BE123C", color: "FFFFFF", align: "center" } },
            { text: isArabic ? "نوع السجل" : "Log Type", options: { bold: true, fill: "BE123C", color: "FFFFFF", align: "center" } },
            { text: isArabic ? "التخصص" : "Discipline", options: { bold: true, fill: "BE123C", color: "FFFFFF", align: "center" } },
            { text: isArabic ? "أيام التأخير" : "Delay Days", options: { bold: true, fill: "BE123C", color: "FFFFFF", align: "center" } },
            { text: isArabic ? "الجهة المسؤولة عن الإجراء" : "Action Owner", options: { bold: true, fill: "BE123C", color: "FFFFFF", align: "center" } },
            { text: isArabic ? "تاريخ التقديم" : "Submission Date", options: { bold: true, fill: "BE123C", color: "FFFFFF", align: "center" } }
        ];
        tableRows.push(headers);

        dashData.topOverdueItems.forEach((item, idx) => {
            const responsible = getStatusCodeCategory(item) === 'PENDING'
                ? (item.consultant || projectInfo?.consultantName || (isArabic ? 'الاستشاري المشرف' : 'Consultant'))
                : (item.contractor || projectInfo?.contractorName || (isArabic ? 'المقاول الرئيسي' : 'Contractor'));
            const isEven = idx % 2 === 1;
            const bg = isEven ? "FFFFFF" : "FFF1F2";

            tableRows.push([
                { text: `#${idx + 1}`, options: { fill: bg, align: "center", bold: true, color: "BE123C" } },
                { text: item.docNo || "-", options: { fill: bg, align: "left", bold: true, color: "1E293B" } },
                { text: item.documentType || "-", options: { fill: bg, align: "center", color: "334155" } },
                { text: item.trade || item.discipline || "General", options: { fill: bg, align: "center", color: "334155" } },
                { text: `${item.delayDays} ` + (isArabic ? "يوم" : "days"), options: { fill: bg, align: "center", bold: true, color: "BE123C" } },
                { text: responsible, options: { fill: bg, align: "center", color: "1E293B" } },
                { text: item.submissionDate || "-", options: { fill: bg, align: "center", color: "64748B" } }
            ]);
        });

        slide.addTable(tableRows, {
            x: 0.5, y: 3.65, w: 9.0,
            colW: [0.6, 2.6, 1.0, 1.0, 1.0, 1.8, 1.0],
            margin: [2, 2, 2, 2],
            fontSize: 7.5,
            border: { type: "solid", pt: 0.5, color: "FECDD3" }
        });
    }
};

// 3. Add Register Breakdown Table Slide (Matching ReportTable.tsx Full Tabular Breakdown)
export const addRegisterBreakdownSlide = (
    pres: pptxgen,
    dashData: ExecutiveDashboardData,
    isMonthly: boolean,
    projectInfo: ProjectSettings | null,
    logoUrl?: string,
    options?: any
) => {
    const isArabic = !!options?.arabicEnabled;
    const font = options?.fontFace || "Arial";

    const baseSlideTitle = isMonthly
        ? (isArabic ? "جدول تفصيل السجلات الهندسية (شهري)" : "MONTHLY PRIMARY DETAIL REGISTER BREAKDOWN")
        : (isArabic ? "جدول تفصيل السجلات الهندسية (تراكمي)" : "CUMULATIVE PRIMARY DETAIL REGISTER BREAKDOWN");

    const headers = [
        { text: isArabic ? "نوع المعاملة" : "Log Type", options: { bold: true, fill: "203864", color: "FFFFFF", align: "left", fontSize: 9 } },
        { text: isArabic ? "الأولوية" : "Priority", options: { bold: true, fill: "203864", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "مراجعة\n00" : "Rev.00\nRows", options: { bold: true, fill: "334155", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "مراجعات\nلاحقة" : "Further\nRev.", options: { bold: true, fill: "334155", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "إجمالي\nالصفوف" : "Total\nRows", options: { bold: true, fill: "1E293B", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "معتمد\nصفوف" : "Row\nApp/Cls", options: { bold: true, fill: "065F46", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "مرفوض\nصفوف" : "Row\nRej/Opn", options: { bold: true, fill: "991B1B", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "معلق\nصفوف" : "Row\nPend.", options: { bold: true, fill: "92400E", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "البنود\nالفريدة" : "Total\nUnique", options: { bold: true, fill: "1E3A8A", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "معتمد\nحالي" : "Cur.\nAppr.", options: { bold: true, fill: "047857", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "مرفوض\nمفتوح" : "Cur. Rej\nOpen", options: { bold: true, fill: "BE123C", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "مرفوض\nمغلق" : "Cur. Rej\nClosed", options: { bold: true, fill: "881337", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "مغلق\nنهائي" : "Final\nClosed", options: { bold: true, fill: "0F766E", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "معلق\nحالي" : "Cur.\nPend.", options: { bold: true, fill: "D97706", color: "FFFFFF", align: "center", fontSize: 9 } },
        { text: isArabic ? "غير\nمصنف" : "Unclass.", options: { bold: true, fill: "64748B", color: "FFFFFF", align: "center", fontSize: 9 } }
    ];

    let sumRev0 = 0;
    let sumFurther = 0;
    let sumSheets = 0;
    let sumRowAppClosed = 0;
    let sumRowRejOpen = 0;
    let sumRowPending = 0;
    let sumUnique = 0;
    let sumCurApp = 0;
    let sumCurRejOpen = 0;
    let sumCurRejClosed = 0;
    let sumCurFinalClosed = 0;
    let sumCurPending = 0;
    let sumCurUnclassified = 0;
    let sumCritical = 0;

    const allDataRows: any[][] = [];

    dashData.byDocType.forEach((row, idx) => {
        const isEven = idx % 2 === 1;
        const bg = isEven ? "F8FAFC" : "FFFFFF";
        const crit = row.criticalCount || 0;
        const rowAppClosed = row.stats.rowApprovedClosed ?? ((row.stats.rowApproved || 0) + (row.stats.rowRejectedClosed || 0));
        const rowRejOpen = row.stats.rowRejectedOpen ?? (row.stats.rejectedOpenRows || 0);
        const rowPending = row.stats.rowPending || 0;

        sumRev0 += (row.stats.totalSheetsRev0 || 0);
        sumFurther += (row.stats.totalSheetsFurtherRev || 0);
        sumSheets += (row.stats.totalSubmittedSheets || 0);
        sumRowAppClosed += rowAppClosed;
        sumRowRejOpen += rowRejOpen;
        sumRowPending += rowPending;
        sumUnique += (row.stats.totalUniqueDrawings || 0);
        sumCurApp += (row.stats.currentApproved || 0);
        sumCurRejOpen += (row.stats.currentRejectedOpen || 0);
        sumCurRejClosed += (row.stats.currentRejectedClosed || 0);
        sumCurFinalClosed += (row.stats.currentFinalClosed || 0);
        sumCurPending += (row.stats.pending || 0);
        sumCurUnclassified += (row.stats.unclassified || 0);
        sumCritical += crit;

        allDataRows.push([
            { text: row.documentType, options: { fill: bg, align: "left", bold: true, color: "203864" } },
            { text: crit > 0 ? `CRITICAL (${crit})` : "-", options: { fill: crit > 0 ? "FFF1F2" : bg, align: "center", bold: crit > 0, color: crit > 0 ? "BE123C" : "64748B" } },
            { text: String(row.stats.totalSheetsRev0 || 0), options: { fill: bg, align: "center" } },
            { text: String(row.stats.totalSheetsFurtherRev || 0), options: { fill: bg, align: "center" } },
            { text: String(row.stats.totalSubmittedSheets || 0), options: { fill: "F1F5F9", align: "center", bold: true, color: "0F172A" } },
            { text: String(rowAppClosed), options: { fill: bg, align: "center", color: "065F46" } },
            { text: String(rowRejOpen), options: { fill: bg, align: "center", color: "991B1B" } },
            { text: String(rowPending), options: { fill: bg, align: "center", color: "92400E" } },
            { text: String(row.stats.totalUniqueDrawings || 0), options: { fill: "EFF6FF", align: "center", bold: true, color: "1E3A8A" } },
            { text: String(row.stats.currentApproved || 0), options: { fill: bg, align: "center", bold: true, color: "047857" } },
            { text: String(row.stats.currentRejectedOpen || 0), options: { fill: bg, align: "center", color: "BE123C" } },
            { text: String(row.stats.currentRejectedClosed || 0), options: { fill: bg, align: "center", color: "881337" } },
            { text: String(row.stats.currentFinalClosed || 0), options: { fill: bg, align: "center", color: "0F766E" } },
            { text: String(row.stats.pending || 0), options: { fill: bg, align: "center", color: "D97706" } },
            { text: String(row.stats.unclassified || 0), options: { fill: bg, align: "center", color: "64748B" } }
        ]);
    });

    // Total Row
    const totalRow = [
        { text: isArabic ? "الإجمالي الكلي" : "TOTAL", options: { fill: "DDEBF7", align: "left", bold: true, color: "203864" } },
        { text: sumCritical > 0 ? `CRITICAL (${sumCritical})` : "-", options: { fill: "DDEBF7", align: "center", bold: sumCritical > 0, color: sumCritical > 0 ? "BE123C" : "64748B" } },
        { text: String(sumRev0), options: { fill: "DDEBF7", align: "center", bold: true, color: "203864" } },
        { text: String(sumFurther), options: { fill: "DDEBF7", align: "center", bold: true, color: "203864" } },
        { text: String(sumSheets), options: { fill: "CBD5E1", align: "center", bold: true, color: "0F172A" } },
        { text: String(sumRowAppClosed), options: { fill: "DDEBF7", align: "center", bold: true, color: "065F46" } },
        { text: String(sumRowRejOpen), options: { fill: "DDEBF7", align: "center", bold: true, color: "991B1B" } },
        { text: String(sumRowPending), options: { fill: "DDEBF7", align: "center", bold: true, color: "92400E" } },
        { text: String(sumUnique), options: { fill: "BFDBFE", align: "center", bold: true, color: "1E3A8A" } },
        { text: String(sumCurApp), options: { fill: "DDEBF7", align: "center", bold: true, color: "047857" } },
        { text: String(sumCurRejOpen), options: { fill: "DDEBF7", align: "center", bold: true, color: "BE123C" } },
        { text: String(sumCurRejClosed), options: { fill: "DDEBF7", align: "center", bold: true, color: "881337" } },
        { text: String(sumCurFinalClosed), options: { fill: "DDEBF7", align: "center", bold: true, color: "0F766E" } },
        { text: String(sumCurPending), options: { fill: "DDEBF7", align: "center", bold: true, color: "D97706" } },
        { text: String(sumCurUnclassified), options: { fill: "DDEBF7", align: "center", bold: true, color: "64748B" } }
    ];

    // Dynamic pagination: max 11 rows fit comfortably on a single slide without clipping
    const pageSize = options?.registerBreakdownPageSize || 10;
    const totalPages = allDataRows.length <= 11 ? 1 : Math.ceil(allDataRows.length / pageSize);

    for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
        const slide = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
        
        let slideTitle = baseSlideTitle;
        if (totalPages > 1) {
            slideTitle = isArabic
                ? `${baseSlideTitle} - صفحة ${pageIdx + 1} من ${totalPages}${pageIdx > 0 ? " (متابعة)" : ""}`
                : `${baseSlideTitle} — Page ${pageIdx + 1} of ${totalPages}${pageIdx > 0 ? " (Continued)" : ""}`;
        }

        addHeaderAndFooter(pres, slide, slideTitle, projectInfo, logoUrl, options);

        const tableRows: any[] = [];
        // Repeat complete table header on every slide
        tableRows.push(headers);

        const pageData = totalPages === 1 
            ? allDataRows 
            : allDataRows.slice(pageIdx * pageSize, (pageIdx + 1) * pageSize);

        pageData.forEach(r => tableRows.push(r));

        // Add TOTAL row only to the last continuation slide
        if (pageIdx === totalPages - 1) {
            tableRows.push(totalRow);
        }

        slide.addTable(tableRows, {
            x: 0.28, y: 1.10, w: 9.45,
            colW: [1.15, 0.58, 0.52, 0.58, 0.58, 0.58, 0.58, 0.55, 0.62, 0.58, 0.62, 0.58, 0.58, 0.52, 0.56],
            margin: [2, 2, 2, 2],
            fontSize: 9.0,
            border: { type: "solid", pt: 0.5, color: "CBD5E1" }
        });
    }
};

// 4. Add Strategic Recommendations Slide (Matching ReportTable.tsx Recommendations Panel)
export const addRecommendationsSlide = (
    pres: pptxgen,
    dashData: ExecutiveDashboardData,
    isMonthly: boolean,
    projectInfo: ProjectSettings | null,
    logoUrl?: string,
    options?: any
) => {
    const slide = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
    const isArabic = !!options?.arabicEnabled;
    const font = options?.fontFace || "Arial";

    const slideTitle = isMonthly
        ? (isArabic ? "التوصيات وخطة العمل التنفيذية (شهري)" : "MONTHLY STRATEGIC RECOMMENDATIONS & ACTION PLAN")
        : (isArabic ? "التوصيات وخطة العمل التنفيذية (تراكمي)" : "CUMULATIVE STRATEGIC RECOMMENDATIONS & ACTION PLAN");

    addHeaderAndFooter(pres, slide, slideTitle, projectInfo, logoUrl, options);

    // 2x2 Grid of Recommendation Cards
    const recs = dashData.priorityRecommendations.slice(0, 4);
    const cardW = 4.45;
    const cardH = 1.95;
    const startX = 0.4;
    const gapX = 0.3;
    const startY = 1.05;
    const gapY = 0.2;

    recs.forEach((rec, idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const xPos = startX + col * (cardW + gapX);
        const yPos = startY + row * (cardH + gapY);

        let priorityColor = "2563EB";
        let priorityBg = "EFF6FF";
        if (rec.priority === 'CRITICAL') {
            priorityColor = "DC2626";
            priorityBg = "FEF2F2";
        } else if (rec.priority === 'HIGH') {
            priorityColor = "EA580C";
            priorityBg = "FFF7ED";
        }

        slide.addShape(pres.ShapeType.roundRect, {
            x: xPos, y: yPos, w: cardW, h: cardH,
            fill: { color: "FFFFFF" },
            line: { color: "CBD5E1", width: 1 }
        });

        // Priority Badge
        slide.addShape(pres.ShapeType.roundRect, {
            x: xPos + 0.15, y: yPos + 0.15, w: 1.2, h: 0.28,
            fill: { color: priorityBg },
            line: { color: priorityColor, width: 0.5 }
        });
        slide.addText(rec.priority, {
            x: xPos + 0.15, y: yPos + 0.17, w: 1.2, h: 0.24,
            fontSize: 7.5, bold: true, color: priorityColor, align: "center", fontFace: font
        });

        // Action Name
        slide.addText(isArabic ? rec.actionAr : rec.action, {
            x: xPos + 1.45, y: yPos + 0.15, w: cardW - 1.6, h: 0.28,
            fontSize: 9.5, bold: true, color: "203864", fontFace: font, align: isArabic ? "right" : "left"
        });

        // Separator line
        slide.addShape(pres.ShapeType.rect, {
            x: xPos + 0.15, y: yPos + 0.5, w: cardW - 0.3, h: 0.01,
            fill: { color: "E2E8F0" }
        });

        // Detail text
        slide.addText(isArabic ? rec.ar : rec.en, {
            x: xPos + 0.15, y: yPos + 0.58, w: cardW - 0.3, h: 1.25,
            fontSize: 8.5, color: "475569", fontFace: font, align: isArabic ? "right" : "left"
        });
    });
};

export function getRegisterTitle(bt: string, language: 'ar' | 'en' = 'en'): { name: string; subtitle: string } {
    const titles: Record<string, { ar: string; en: string; subtitleAr: string; subtitleEn: string }> = {
        SDW: { ar: 'المخططات التنفيذية (Shop Drawings)', en: 'Shop Drawings Register', subtitleAr: 'سجل اعتمادات ومراجعات مخططات الورشة التنفيذية', subtitleEn: 'Shop Drawing Approval & Engineering Review' },
        SHD: { ar: 'المخططات التنفيذية (Shop Drawings)', en: 'Shop Drawings Register', subtitleAr: 'سجل اعتمادات ومراجعات مخططات الورشة التنفيذية', subtitleEn: 'Shop Drawing Approval & Engineering Review' },
        ABD: { ar: 'مخططات كما تم التنفيذ (As-Built Drawings)', en: 'As-Built Drawings Register', subtitleAr: 'سجل اعتمادات المخططات المنفذة على الطبيعة', subtitleEn: 'As-Built Drawings & Record Documentation' },
        WIR: { ar: 'طلبات فحص الأعمال (Work Inspection Requests)', en: 'Work Inspection Requests (WIR)', subtitleAr: 'سجل استلام وفحص الأعمال بالموقع', subtitleEn: 'Site Works Inspection & Approvals' },
        MIR: { ar: 'طلبات فحص المواد (Material Inspection Requests)', en: 'Material Inspection Requests (MIR)', subtitleAr: 'سجل فحص واستلام المواد الموردة للموقع', subtitleEn: 'Material Delivery & Site Inspection' },
        MAR: { ar: 'اعتمادات المواد (Material Approval Requests)', en: 'Material Approval Requests (MAR)', subtitleAr: 'سجل اعتمادات وتوريد المواد والعينات', subtitleEn: 'Material Submittal & Vendor Approval' },
        RFI: { ar: 'طلبات الاستفسار الفني (Requests for Information)', en: 'Requests for Information (RFI)', subtitleAr: 'سجل الاستفسارات الفنية والتوضيحات الهندسية', subtitleEn: 'Technical Requests & Clarifications' },
        NCR: { ar: 'تقارير عدم المطابقة (Non-Conformance Reports)', en: 'Non-Conformance Reports (NCR)', subtitleAr: 'سجل تقارير عدم المطابقة والإجراءات التصحيحية', subtitleEn: 'Quality Non-Conformance & Corrective Actions' },
        SOR: { ar: 'ملاحظات الموقع الميدانية (Site Observation Reports)', en: 'Site Observation Reports (SOR)', subtitleAr: 'سجل ملاحظات السلامة والجودة بالموقع', subtitleEn: 'Site Safety & Quality Observations' },
        DOC: { ar: 'Document Submittals (DOC)', en: 'Document Submittals (DOC)', subtitleAr: 'سجل تقديمات الوثائق والخطابات الفنية', subtitleEn: 'Technical Documents & Transmittals' },
        'DOC-ARCH': { ar: 'DOC-ARCH', en: 'DOC-ARCH', subtitleAr: 'سجل تقديمات الوثائق والمعاملات المعمارية', subtitleEn: 'Architectural Technical Submittals' },
        'DOC-MECH': { ar: 'DOC-MECH', en: 'DOC-MECH', subtitleAr: 'سجل تقديمات الوثائق والمعاملات الميكانيكية', subtitleEn: 'Mechanical Technical Submittals' },
        'DOC-ELEC': { ar: 'DOC-ELEC', en: 'DOC-ELEC', subtitleAr: 'سجل تقديمات الوثائق والمعاملات الكهربائية', subtitleEn: 'Electrical Technical Submittals' },
        'DOC-GENERAL': { ar: 'DOC-GEN', en: 'DOC-GEN', subtitleAr: 'سجل تقديمات الوثائق العامة وإجراءات السلامة والجودة', subtitleEn: 'General Technical Submittals & HSE Documentation' },
        'DOC-GEN': { ar: 'DOC-GEN', en: 'DOC-GEN', subtitleAr: 'سجل تقديمات الوثائق العامة وإجراءات السلامة والجودة', subtitleEn: 'General Technical Submittals & HSE Documentation' },
        'DOC-STR': { ar: 'DOC-STR', en: 'DOC-STR', subtitleAr: 'سجل تقديمات الوثائق الإنشائية', subtitleEn: 'Structural Technical Submittals' },
        'DOC-LANDSCAPE': { ar: 'DOC-LANDSCAPE', en: 'DOC-LANDSCAPE', subtitleAr: 'سجل تقديمات وثائق تنسيق الموقع', subtitleEn: 'Landscape Technical Submittals' },
        'DOC-INFRA': { ar: 'DOC-INFRA', en: 'DOC-INFRA', subtitleAr: 'سجل تقديمات وثائق البنية التحتية', subtitleEn: 'Infrastructure Technical Submittals' },
        QS: { ar: 'حصر الكميات (Quantity Surveying)', en: 'Quantity Survey Submittals (QS)', subtitleAr: 'سجل حصر الكميات والمستخلصات', subtitleEn: 'Quantity Survey & BOQ Submittals' },
        LTR: { ar: 'المراسلات والخطابات الرسمية (Correspondence)', en: 'Project Correspondence (LTR)', subtitleAr: 'سجل الخطابات والمراسلات المتبادلة', subtitleEn: 'Project Letters & Communications' }
    };

    if (titles[bt]) {
        return {
            name: language === 'ar' ? titles[bt].ar : titles[bt].en,
            subtitle: language === 'ar' ? titles[bt].subtitleAr : titles[bt].subtitleEn
        };
    }

    return {
        name: bt,
        subtitle: language === 'ar' ? `سجل هندسي: ${bt}` : `Engineering Register: ${bt}`
    };
}

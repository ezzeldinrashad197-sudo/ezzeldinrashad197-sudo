import pptxgen from "pptxgenjs";
import { ProjectSettings, SubmittalRow } from "../types";
import { calculateStats, calculateNCRStats, calculateSORStats, calculateLTRStats, resolveRowDiscipline, getDocumentIdentityKey, getStatusCodeCategory, processRevisionEngine } from "../utils/calculations";
import { isEntityOverdue } from "./calculationFoundation";
import { resolveSLAThresholdDays } from "./slaEngine";
import { isExcludedRow } from "./managementReportOutput";
import {
  compileStatsForBaseType,
  computeTradeBreakdown,
  renderLuxeLogoBox,
  addHeaderAndFooter,
  addDividerSlide,
  buildTableData,
  defineStructusightSlideMaster,
  calculateExecutiveDashboardData,
  addExecutiveOverviewSlide,
  addChartsAndBottlenecksSlide,
  addRegisterBreakdownSlide,
  addRecommendationsSlide
} from "./exportHelpers";
import { calculateTableLayout } from "./presentationLayoutEngine";

export const generatePptxReport = async (
    data: SubmittalRow[], 
    projectInfo: ProjectSettings | null, 
    mode: 'monthly' | 'cumulative' | 'presentation',
    filters?: { filterMonthly?: (row: SubmittalRow) => boolean, filterCumulative?: (row: SubmittalRow) => boolean },
    options?: {
        pendingPageSize?: number;
        rejectedPageSize?: number;
        showRefCol?: boolean;
        showTradeCol?: boolean;
        showRemarksCol?: boolean;
        monthlyStart?: string;
        monthlyEnd?: string;
        startDate?: string;
        endDate?: string;
        cutoffDate?: string;
        selectedSections?: string[];
        slideRangeStart?: number;
        slideRangeEnd?: number;
        arabicEnabled?: boolean;
        primaryColor?: string;
        accentColor?: string;
        pageSize?: string;
        orientation?: string;
        coverStyle?: string;
        fontFace?: string;
        showLogo?: boolean;
        showProjectInfo?: boolean;
        showSignatures?: boolean;
        showFooterNotes?: boolean;
        customHeader?: string;
        customFooter?: string;
        logoUrl?: string;
        deckType?: 'executive' | 'dossier' | 'full';
        executiveOnly?: boolean;
        matchesFilters?: (row: SubmittalRow) => boolean;
        isExcludedFromGeneralStats?: (row: SubmittalRow) => boolean;
    }
) => {
    const PptxGenCtor: any = typeof (pptxgen as any) === "function" ? pptxgen : (pptxgen as any).default;
    let pres = new PptxGenCtor();
    pres.layout = "LAYOUT_16x9";
    pres.author = "StructuSight Engineering Intelligence Platform";
    pres.company = "Corporate Management Report";
    let titleStr = mode === 'monthly' ? 'Monthly' : (mode === 'presentation' ? 'Presentation' : 'Cumulative');
    pres.title = `StructuSight Intelligence - ${titleStr} Report`;

    // Define native slide master layout for branding and metadata consistency
    defineStructusightSlideMaster(pres, projectInfo, options);

    // Apply user-selected filters to the report population, but retain the
    // complete source dataset as revision context for historical calculations.
    const visibleReportData = options?.matchesFilters
        ? data.filter(options.matchesFilters)
        : data;
    const generalReportData = (mode === 'monthly' || mode === 'cumulative' || mode === 'presentation') && options?.isExcludedFromGeneralStats
        ? visibleReportData.filter(row => !options.isExcludedFromGeneralStats!(row))
        : visibleReportData;
    // Keep excluded-from-general-KPI records available to their dedicated register
    // detail slides; use a separate population for executive aggregate metrics.
    let cumulativeWorkingData = visibleReportData;
    let monthlyWorkingData = visibleReportData;
    let cumulativeGeneralWorkingData = generalReportData;
    let monthlyGeneralWorkingData = generalReportData;
    
    if (filters) {
        if (filters.filterCumulative) {
            cumulativeWorkingData = visibleReportData.filter(filters.filterCumulative);
            cumulativeGeneralWorkingData = generalReportData.filter(filters.filterCumulative);
        }
        if (filters.filterMonthly) {
            monthlyWorkingData = visibleReportData.filter(filters.filterMonthly);
            monthlyGeneralWorkingData = generalReportData.filter(filters.filterMonthly);
        }
    }

    const isArabic = !!options?.arabicEnabled;
    const cutoffDate = options?.monthlyEnd || options?.endDate || options?.cutoffDate;

    // Compile Executive Dashboard Data for Monthly and Cumulative scopes
    const monthlyDashboard = calculateExecutiveDashboardData(monthlyGeneralWorkingData, data, true, isArabic ? 'ar' : 'en', cutoffDate, projectInfo);
    const cumulativeDashboard = calculateExecutiveDashboardData(cumulativeGeneralWorkingData, data, false, isArabic ? 'ar' : 'en', cutoffDate, projectInfo);

    const assertStatusReconciliation = (scope: string, dashboard: any) => {
        const stats = dashboard?.globalStats || {};
        const uniqueItems = Number(stats.totalUniqueDrawings ?? stats.totalUniqueItems ?? 0);
        const classifiedItems =
            Number(stats.approved || 0) +
            Number(stats.rejectedOpen || 0) +
            Number(stats.rejectedClosed || 0) +
            Number(stats.finalClosed || stats.currentFinalClosed || 0) +
            Number(stats.pending || 0) +
            Number(stats.unclassified || 0);
        if (!Number.isFinite(uniqueItems) || uniqueItems !== classifiedItems) {
            throw new Error(
                `PPTX export blocked: ${scope} status reconciliation failed (unique=${uniqueItems}, classified=${classifiedItems}, delta=${uniqueItems - classifiedItems}).`
            );
        }
    };
    assertStatusReconciliation('Monthly', monthlyDashboard);
    assertStatusReconciliation('Cumulative', cumulativeDashboard);

    const addTradeBreakdownSlides = (scopeDataset: SubmittalRow[], isMonthlyScope: boolean) => {
        const tradePopulation = isMonthlyScope ? monthlyGeneralWorkingData : cumulativeGeneralWorkingData;
        const rows = computeTradeBreakdown(tradePopulation, data, cutoffDate, projectInfo);
        if (rows.length === 0) return;
        const hasUnclassified = rows.some(r => (r.unclassified || 0) > 0);
        const pageSize = 12;
        const chunks: typeof rows[] = [];
        for (let i = 0; i < rows.length; i += pageSize) {
            chunks.push(rows.slice(i, i + pageSize));
        }

        const totals = rows.reduce((acc, r) => ({
            uniqueRev00: acc.uniqueRev00 + r.uniqueRev00,
            uniqueFurtherRev: acc.uniqueFurtherRev + r.uniqueFurtherRev,
            rev00Rows: acc.rev00Rows + r.rev00Rows,
            furtherRevRows: acc.furtherRevRows + r.furtherRevRows,
            totalRows: acc.totalRows + r.totalRows,
            approved: acc.approved + r.approved,
            rejected: acc.rejected + r.rejected,
            pending: acc.pending + r.pending,
            unclassified: acc.unclassified + (r.unclassified || 0)
        }), { uniqueRev00: 0, uniqueFurtherRev: 0, rev00Rows: 0, furtherRevRows: 0, totalRows: 0, approved: 0, rejected: 0, pending: 0, unclassified: 0 });

        chunks.forEach((chunk, cIdx) => {
            const slide = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
            const baseTitle = isMonthlyScope
                ? (isArabic ? "تحليل التخصصات الهندسية (شهري)" : "MONTHLY DISCIPLINE METRICS & WORKLOAD BREAKDOWN")
                : (isArabic ? "تحليل التخصصات الهندسية التراكمي" : "LIFETIME DISCIPLINE METRICS & WORKLOAD BREAKDOWN");
            const title = chunks.length > 1 ? `${baseTitle} (${cIdx + 1}/${chunks.length})` : baseTitle;
            addHeaderAndFooter(pres, slide, title, projectInfo, logoUrl, options);

            const headers: any[] = [
                { text: isArabic ? "التخصص" : "Discipline", options: { bold: true, fill: "203864", color: "FFFFFF", align: "left", fontSize: 8.5 } },
                { text: isArabic ? "فريدة\nR00" : "Unique\nRev.00", options: { bold: true, fill: "1E3A8A", color: "FFFFFF", align: "center", fontSize: 8.5 } },
                { text: isArabic ? "فريدة\nلاحقة" : "Unique\nFurther", options: { bold: true, fill: "1E3A8A", color: "FFFFFF", align: "center", fontSize: 8.5 } },
                { text: isArabic ? "صفوف\nR00" : "Rev.00\nRows", options: { bold: true, fill: "334155", color: "FFFFFF", align: "center", fontSize: 8.5 } },
                { text: isArabic ? "صفوف\nلاحقة" : "Further\nRows", options: { bold: true, fill: "334155", color: "FFFFFF", align: "center", fontSize: 8.5 } },
                { text: isArabic ? "إجمالي\nالصفوف" : "Total\nRows", options: { bold: true, fill: "0F172A", color: "FFFFFF", align: "center", fontSize: 8.5 } },
                { text: isArabic ? "معتمد" : "Approved", options: { bold: true, fill: "047857", color: "FFFFFF", align: "center", fontSize: 8.5 } },
                { text: isArabic ? "مرفوض" : "Rejected", options: { bold: true, fill: "BE123C", color: "FFFFFF", align: "center", fontSize: 8.5 } },
                { text: isArabic ? "معلق" : "Pending", options: { bold: true, fill: "D97706", color: "FFFFFF", align: "center", fontSize: 8.5 } }
            ];
            if (hasUnclassified) {
                headers.push({ text: isArabic ? "غير مصنف" : "Unclass.", options: { bold: true, fill: "475569", color: "FFFFFF", align: "center", fontSize: 8.5 } });
            }

            const tRows: any[] = [headers];
            chunk.forEach((r, idx) => {
                const bg = idx % 2 === 1 ? "F8FAFC" : "FFFFFF";
                const rowCells: any[] = [
                    { text: r.trade, options: { fill: bg, align: "left", bold: true, color: "1E293B", fontSize: 8.5 } },
                    { text: String(r.uniqueRev00), options: { fill: bg, align: "center", bold: true, color: "1E3A8A", fontSize: 8.5 } },
                    { text: String(r.uniqueFurtherRev), options: { fill: bg, align: "center", bold: true, color: "1E3A8A", fontSize: 8.5 } },
                    { text: String(r.rev00Rows), options: { fill: bg, align: "center", color: "334155", fontSize: 8.5 } },
                    { text: String(r.furtherRevRows), options: { fill: bg, align: "center", color: "334155", fontSize: 8.5 } },
                    { text: String(r.totalRows), options: { fill: bg, align: "center", bold: true, color: "0F172A", fontSize: 8.5 } },
                    { text: String(r.approved), options: { fill: bg, align: "center", bold: true, color: "047857", fontSize: 8.5 } },
                    { text: String(r.rejected), options: { fill: bg, align: "center", bold: true, color: "BE123C", fontSize: 8.5 } },
                    { text: String(r.pending), options: { fill: bg, align: "center", bold: true, color: "D97706", fontSize: 8.5 } }
                ];
                if (hasUnclassified) {
                    rowCells.push({ text: String(r.unclassified || 0), options: { fill: bg, align: "center", color: "475569", fontSize: 8.5 } });
                }
                tRows.push(rowCells);
            });

            if (cIdx === chunks.length - 1) {
                const totCells: any[] = [
                    { text: isArabic ? "الإجمالي" : "TOTAL", options: { fill: "DDEBF7", align: "left", bold: true, color: "203864", fontSize: 8.5 } },
                    { text: String(totals.uniqueRev00), options: { fill: "DDEBF7", align: "center", bold: true, color: "1E3A8A", fontSize: 8.5 } },
                    { text: String(totals.uniqueFurtherRev), options: { fill: "DDEBF7", align: "center", bold: true, color: "1E3A8A", fontSize: 8.5 } },
                    { text: String(totals.rev00Rows), options: { fill: "DDEBF7", align: "center", bold: true, color: "203864", fontSize: 8.5 } },
                    { text: String(totals.furtherRevRows), options: { fill: "DDEBF7", align: "center", bold: true, color: "203864", fontSize: 8.5 } },
                    { text: String(totals.totalRows), options: { fill: "DDEBF7", align: "center", bold: true, color: "0F172A", fontSize: 8.5 } },
                    { text: String(totals.approved), options: { fill: "DDEBF7", align: "center", bold: true, color: "047857", fontSize: 8.5 } },
                    { text: String(totals.rejected), options: { fill: "DDEBF7", align: "center", bold: true, color: "BE123C", fontSize: 8.5 } },
                    { text: String(totals.pending), options: { fill: "DDEBF7", align: "center", bold: true, color: "D97706", fontSize: 8.5 } }
                ];
                if (hasUnclassified) {
                    totCells.push({ text: String(totals.unclassified), options: { fill: "DDEBF7", align: "center", bold: true, color: "475569", fontSize: 8.5 } });
                }
                tRows.push(totCells);
            }

            const colW = hasUnclassified
                ? [1.5, 0.85, 0.85, 0.85, 0.85, 0.9, 0.85, 0.85, 0.85, 0.85]
                : [1.7, 0.95, 0.95, 0.9, 0.9, 0.95, 0.95, 0.95, 0.95];

            slide.addTable(tRows, {
                x: 0.4, y: 1.05, w: 9.2,
                colW,
                margin: [2, 2, 2, 2],
                fontFace: font,
                border: { type: "solid", pt: 0.5, color: "CBD5E1" }
            });
        });
    };

    const typeMap: Record<string, string> = {
      'SHD': 'SHOP DRAWINGS',
      'SDW': 'SHOP DRAWINGS',
      'ABD': 'AS-BUILT DRAWINGS',
      'MAR': 'MATERIAL SUBMITTALS',
      'MIR': 'MATERIAL INSPECTION REQUEST',
      'WIR': 'INSPECTION REQUEST',
      'RFI': 'REQUEST FOR INFORMATION',
      'NCR': 'NON-CONFORMANCE REPORT',
      'QS': 'QUANTITY SURVEY SUBMITTALS',
      'DOC': 'DOCUMENT CONTROL SUBMITTALS',
      'PQ': 'PRE-QUALIFICATIONS',
      'PRQ': 'PRE-QUALIFICATIONS',
      'TRS': 'TRANSMITTALS',
      'SOR': 'SITE OBSERVATION REPORT',
      'LTR': 'LETTERS IN & OUT'
    };

    // Prepare Base Types
    const orderedPredefinedBaseTypes = ['ABD', 'SDW', 'SHD', 'MAR', 'QS', 'DOC', 'RFI', 'LTR', 'WIR', 'MIR', 'NCR', 'SOR'];
    const baseTypes = Array.from(new Set(visibleReportData.map(d => {
        if (d.workflowFamily && d.workflowFamily !== 'UNKNOWN') {
            const wf = d.workflowFamily.toUpperCase();
            return wf === 'LETTER' ? 'LTR' : wf;
        }
        const dt = (d.documentType || d.logType || "GENERAL").trim().toUpperCase();
        if (dt.startsWith('NCR') || dt.includes('NCR')) return 'NCR';
        return dt.split('-')[0].trim().toUpperCase();
    }))).filter(Boolean)
        .filter(t => !['CORRESPONDENCE', 'LETTERS'].includes(t))
        .sort((a, b) => {
            let ai = orderedPredefinedBaseTypes.indexOf(a);
            let bi = orderedPredefinedBaseTypes.indexOf(b);
            if (ai === -1) ai = 999;
            if (bi === -1) bi = 999;
            if (ai === bi) return a.localeCompare(b);
            return ai - bi;
        });

    const isSectionSelected = (sec: string) => {
        if (!options?.selectedSections) return true;
        return options.selectedSections.includes(sec);
    };

    // ----------------------------------------------------
    // UNIFIED PRESENTATION & REPORT TEMPLATE GENERATION
    // ----------------------------------------------------
    const logoUrl = options?.logoUrl || projectInfo?.logoUrl;
    const primColor = options?.primaryColor ? options.primaryColor.replace('#', '') : "0A192F";
    const accColor = options?.accentColor ? options.accentColor.replace('#', '') : "D4AF37";
    const font = options?.fontFace || "Arial";
    const style = options?.coverStyle || "luxe"; // luxe, minimal, corporate, bold
    const showLogo = options?.showLogo !== false;

    const reportTitleMain = isArabic 
        ? "مراقبة وإدارة الوثائق" 
        : "DOCUMENT CONTROL";

    const reportSubtitle = mode === 'monthly'
        ? (isArabic ? "التقرير الإحصائي ومؤشرات الأداء الشهرية" : "MONTHLY PERFORMANCE & KPI ANALYTICS")
        : (mode === 'cumulative' 
            ? (isArabic ? "التقرير الإحصائي ومؤشرات الأداء التراكمية" : "CUMULATIVE PERFORMANCE ANALYTICS REPORT")
            : (isArabic ? "العرض التنفيذي التراكمي الشامل" : "EXECUTIVE PERFORMANCE PRESENTATION"));

    // Cover Slide
    if (isSectionSelected('cover')) {
        let coverSlide: any = pres.addSlide();
        
        if (style === "minimal") {
            coverSlide.background = { color: "FAF9F6" };
            coverSlide.addShape(pres.ShapeType.rect, { x: 0, y: 0, w: 0.15, h: 5.625, fill: { color: accColor } });
            
            coverSlide.addText(reportTitleMain, { 
                x: 1.2, y: 1.0, w: 5.8, h: 0.8, 
                fontSize: 34, bold: true, color: primColor, 
                fontFace: font, rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addText(reportSubtitle, { 
                x: 1.2, y: 1.8, w: 5.8, h: 0.8, 
                fontSize: 24, bold: true, color: accColor, 
                fontFace: font, rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addShape(pres.ShapeType.rect, { x: 1.2, y: 2.7, w: 5.5, h: 0.02, fill: { color: accColor } });
            coverSlide.addText(`[${projectInfo?.projectName || 'Project'}]`, { 
                x: 1.2, y: 2.9, w: 5.5, h: 0.4, 
                fontSize: 14, color: "475569", fontFace: font, 
                rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addShape(pres.ShapeType.rect, { x: 1.2, y: 3.5, w: 5.5, h: 0.02, fill: { color: accColor } });
            const dateStr = new Date().toLocaleDateString('en-US', { day: '2-digit', month: 'long', year: 'numeric' });
            coverSlide.addText(isArabic ? `تاريخ التقرير: ${dateStr}` : `Report Date: ${dateStr}`, { 
                x: 1.2, y: 3.7, w: 5.5, h: 0.3, 
                fontSize: 13, color: "475569", fontFace: font,
                rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addText(`[${projectInfo?.contractorName || 'Contractor'}]`, { 
                x: 1.2, y: 4.1, w: 5.5, h: 0.3, 
                fontSize: 13, color: "475569", fontFace: font,
                rtl: isArabic, align: isArabic ? "right" : "left"
            });
        } else if (style === "corporate") {
            coverSlide.background = { color: "F1F5F9" };
            coverSlide.addShape(pres.ShapeType.rect, { x: 0, y: 0, w: 3.2, h: 5.625, fill: { color: primColor } });
            
            coverSlide.addText(reportTitleMain, { 
                x: 3.7, y: 1.0, w: 5.4, h: 0.8, 
                fontSize: 32, bold: true, color: primColor, 
                fontFace: font, rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addText(reportSubtitle, { 
                x: 3.7, y: 1.8, w: 5.4, h: 0.8, 
                fontSize: 22, bold: true, color: accColor, 
                fontFace: font, rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addShape(pres.ShapeType.rect, { x: 3.7, y: 2.7, w: 5.5, h: 0.02, fill: { color: accColor } });
            coverSlide.addText(`[${projectInfo?.projectName || 'Project'}]`, { 
                x: 3.7, y: 2.9, w: 5.5, h: 0.4, 
                fontSize: 14, color: "334155", fontFace: font, 
                rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addShape(pres.ShapeType.rect, { x: 3.7, y: 3.5, w: 5.5, h: 0.02, fill: { color: accColor } });
            const dateStr = new Date().toLocaleDateString('en-US', { day: '2-digit', month: 'long', year: 'numeric' });
            coverSlide.addText(isArabic ? `تاريخ التقرير: ${dateStr}` : `Report Date: ${dateStr}`, { 
                x: 3.7, y: 3.7, w: 5.5, h: 0.3, 
                fontSize: 13, color: "334155", fontFace: font,
                rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addText(`[${projectInfo?.contractorName || 'Contractor'}]`, { 
                x: 3.7, y: 4.1, w: 5.5, h: 0.3, 
                fontSize: 13, color: "334155", fontFace: font,
                rtl: isArabic, align: isArabic ? "right" : "left"
            });
        } else {
            // Luxe Deep or Bold Geometric
            coverSlide.background = { color: primColor };
            coverSlide.addShape(pres.ShapeType.rect, { x: 0, y: 0, w: 0.15, h: 5.625, fill: { color: accColor } });
            
            coverSlide.addText(reportTitleMain, { 
                x: 1.0, y: 1.0, w: 6.2, h: 0.8, 
                fontSize: 34, bold: true, color: "FFFFFF", 
                fontFace: font, rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addText(reportSubtitle, { 
                x: 1.0, y: 1.8, w: 6.2, h: 0.8, 
                fontSize: 24, bold: true, color: accColor, 
                fontFace: font, rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addShape(pres.ShapeType.rect, { x: 1.0, y: 2.7, w: 5.5, h: 0.02, fill: { color: accColor } });
            coverSlide.addText(`[${projectInfo?.projectName || 'Project'}]`, { 
                x: 1.0, y: 2.9, w: 5.5, h: 0.4, 
                fontSize: 14, color: "FFFFFF", fontFace: font, 
                rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addShape(pres.ShapeType.rect, { x: 1.0, y: 3.5, w: 5.5, h: 0.02, fill: { color: accColor } });
            const dateStr = new Date().toLocaleDateString('en-US', { day: '2-digit', month: 'long', year: 'numeric' });
            coverSlide.addText(isArabic ? `تاريخ التقرير: ${dateStr}` : `Report Date: ${dateStr}`, { 
                x: 1.0, y: 3.7, w: 5.5, h: 0.3, 
                fontSize: 13, color: "FFFFFF", fontFace: font,
                rtl: isArabic, align: isArabic ? "right" : "left"
            });
            coverSlide.addText(`[${projectInfo?.contractorName || 'Contractor'}]`, { 
                x: 1.0, y: 4.1, w: 5.5, h: 0.3, 
                fontSize: 13, color: "FFFFFF", fontFace: font,
                rtl: isArabic, align: isArabic ? "right" : "left"
            });
        }
        // Cover slide logo placed strictly on the top-right without overlapping header texts
        if (showLogo) {
            renderLuxeLogoBox(pres, coverSlide, 7.5, 0.8, 2.1, 1.2, projectInfo, logoUrl);
        }
    }

    // Index Slide
    if (isSectionSelected('cover')) {
        let idxSlide: any = pres.addSlide();
        idxSlide.addShape(pres.ShapeType.rect, { x: 0, y: 0, w: 3.0, h: 5.625, fill: { color: primColor } });
        idxSlide.addText(isArabic ? "الفهرس" : "INDEX", { 
            x: 0.4, y: 2.0, w: 2.2, h: 0.6, 
            fontSize: 34, bold: true, color: "FFFFFF", 
            fontFace: font, rtl: isArabic, align: isArabic ? "right" : "left" 
        });
        idxSlide.addText(isArabic ? "جدول المحتويات" : "Table of Contents", { 
            x: 0.4, y: 2.6, w: 2.2, h: 0.4, 
            fontSize: 12, color: "CBD5E1", 
            fontFace: font, rtl: isArabic, align: isArabic ? "right" : "left"
        });
        idxSlide.addShape(pres.ShapeType.rect, { x: 0.4, y: 3.2, w: 2.2, h: 0.03, fill: { color: accColor } });
        
        // Index slide logo
        if (showLogo) {
            renderLuxeLogoBox(pres, idxSlide, 8.2, 0.4, 1.4, 0.6, projectInfo, logoUrl);
        }
        
        // Dynamic Table of Contents Items
        const tocItems: { num: string; titleEn: string; titleAr: string; color?: string }[] = [];
        let runningNum = 1;

        if (isSectionSelected('info')) {
            tocItems.push({
                num: String(runningNum++).padStart(2, '0'),
                titleEn: "Project Information & Management Team",
                titleAr: "بيانات المشروع وفريق العمل والإدارة"
            });
        }

        if (isSectionSelected('metrics')) {
            if (mode === 'monthly') {
                tocItems.push({
                    num: String(runningNum++).padStart(2, '0'),
                    titleEn: "Monthly Executive Performance & KPIs",
                    titleAr: "التقرير التنفيذي ومؤشرات الأداء الشهرية"
                });
                tocItems.push({
                    num: String(runningNum++).padStart(2, '0'),
                    titleEn: "Monthly Status Charts & Critical Bottlenecks",
                    titleAr: "المخططات الإحصائية وبؤر التكدس الحرجة"
                });
                if (isSectionSelected('logs')) {
                    tocItems.push({
                        num: String(runningNum++).padStart(2, '0'),
                        titleEn: "Primary Register Workload Breakdown",
                        titleAr: "جدول تفصيل السجلات الهندسية الشامل"
                    });
                }
                tocItems.push({
                    num: String(runningNum++).padStart(2, '0'),
                    titleEn: "Monthly Strategic Recommendations & Action Plan",
                    titleAr: "التوصيات الإدارية وخطة العمل التنفيذية"
                });
            } else if (mode === 'cumulative') {
                tocItems.push({
                    num: String(runningNum++).padStart(2, '0'),
                    titleEn: "Cumulative Performance & Executive KPIs",
                    titleAr: "التقرير التنفيذي ومؤشرات الأداء التراكمية"
                });
                tocItems.push({
                    num: String(runningNum++).padStart(2, '0'),
                    titleEn: "Cumulative Status Charts & Critical Bottlenecks",
                    titleAr: "المخططات الإحصائية وبؤر التكدس الحرجة"
                });
                if (isSectionSelected('logs')) {
                    tocItems.push({
                        num: String(runningNum++).padStart(2, '0'),
                        titleEn: "Primary Register Workload Breakdown",
                        titleAr: "جدول تفصيل السجلات الهندسية الشامل"
                    });
                }
                tocItems.push({
                    num: String(runningNum++).padStart(2, '0'),
                    titleEn: "Cumulative Strategic Recommendations & Action Plan",
                    titleAr: "التوصيات الإدارية وخطة العمل التنفيذية"
                });
            } else {
                tocItems.push({
                    num: String(runningNum++).padStart(2, '0'),
                    titleEn: "Monthly Performance Analytics Dossier",
                    titleAr: "ملف تقييم ومؤشرات الأداء الشهرية"
                });
                tocItems.push({
                    num: String(runningNum++).padStart(2, '0'),
                    titleEn: "Cumulative Performance Analytics Dossier",
                    titleAr: "ملف تقييم ومؤشرات الأداء التراكمية"
                });
            }
        }

        if (isSectionSelected('logs')) {
            baseTypes.slice(0, 4).forEach((bt) => {
                const lName = typeMap[bt] || bt;
                tocItems.push({
                    num: String(runningNum++).padStart(2, '0'),
                    titleEn: `${lName} (${bt}) Detailed Quality Analysis`,
                    titleAr: `تحليل جودة وسجلات تقديمات ${lName}`
                });
            });
        }

        if (isSectionSelected('rejected')) {
            tocItems.push({
                num: String(runningNum++).padStart(2, '0'),
                titleEn: "Top Rejected Items Requiring Resubmission",
                titleAr: "أعلى المعاملات المرفوضة التي تتطلب إعادة تقديم",
                color: "C00000"
            });
        }

        if (isSectionSelected('pending')) {
            tocItems.push({
                num: String(runningNum++).padStart(2, '0'),
                titleEn: "Top Critical Pending Items Overdue",
                titleAr: "أعلى المعاملات المعلقة المتأخرة قيد المراجعة"
            });
        }

        let currentY = 0.95;
        const maxItems = Math.min(tocItems.length, 9);
        const itemGap = maxItems > 7 ? 0.36 : 0.42;

        tocItems.slice(0, maxItems).forEach((item) => {
            const itemBg = item.color || primColor;
            idxSlide.addText(item.num, {
                x: 3.5, y: currentY, w: 0.42, h: 0.26,
                fontSize: 9.5, bold: true, color: "FFFFFF",
                fill: { color: itemBg }, align: "center", fontFace: font
            });
            idxSlide.addText(isArabic ? item.titleAr : item.titleEn, { 
                x: 4.1, y: currentY, w: 5.3, h: 0.26, 
                fontSize: 9.5, bold: true, color: "1E293B", 
                fontFace: font, rtl: isArabic, align: isArabic ? "right" : "left"
            });
            currentY += itemGap;
        });

        idxSlide.addText(`[${projectInfo?.projectName || 'Project'}]  |  Document Control Intelligence  |  [${new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}]`, { 
            x: 3.5, y: 5.15, w: 6.0, h: 0.25, 
            fontSize: 7.5, color: "94A3B8", fontFace: font 
        });
    }

    // Project Info Divider + Content Slides
    if (isSectionSelected('info')) {
        addDividerSlide(pres, isArabic ? "بيانات المشروع والشركاء وفريق العمل" : "Team Members & Project Details", isArabic ? "01 معلومات المشروع" : "01 PROJECT INFORMATION", projectInfo, logoUrl, options);
        let infoSlide = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
        addHeaderAndFooter(pres, infoSlide, isArabic ? "معلومات المشروع العامة" : "PROJECT INFORMATION", projectInfo, logoUrl, options);
        infoSlide.addShape(pres.ShapeType.rect, { x: 0.6, y: 1.5, w: 2.7, h: 1.5, fill: { color: "FFFFFF" }, line: { color: "CBD5E1", width: 1 } });
        infoSlide.addText(isArabic ? "صاحب العمل / المالك" : "Employer", { x: 0.6, y: 1.5, w: 2.7, h: 0.35, fontSize: 10, bold: true, color: "FFFFFF", fill: { color: primColor }, align: "center", fontFace: font });
        infoSlide.addText(projectInfo?.clientName || "N/A", { x: 0.7, y: 1.9, w: 2.5, h: 0.9, fontSize: 14, bold: true, color: "333333", align: "center", valign: "middle", fontFace: font });
        
        infoSlide.addShape(pres.ShapeType.rect, { x: 3.65, y: 1.5, w: 2.7, h: 1.5, fill: { color: "FFFFFF" }, line: { color: "CBD5E1", width: 1 } });
        infoSlide.addText(isArabic ? "الاستشاري المشرف" : "Consultant", { x: 3.65, y: 1.5, w: 2.7, h: 0.35, fontSize: 10, bold: true, color: "FFFFFF", fill: { color: primColor }, align: "center", fontFace: font });
        infoSlide.addText(projectInfo?.consultantName || "N/A", { x: 3.75, y: 1.9, w: 2.5, h: 0.9, fontSize: 14, bold: true, color: "333333", align: "center", valign: "middle", fontFace: font });
        
        infoSlide.addShape(pres.ShapeType.rect, { x: 6.7, y: 1.5, w: 2.7, h: 1.5, fill: { color: "FFFFFF" }, line: { color: "CBD5E1", width: 1 } });
        infoSlide.addText(isArabic ? "مدير المشروع المشرف" : "CA / PM", { x: 6.7, y: 1.5, w: 2.7, h: 0.35, fontSize: 10, bold: true, color: "FFFFFF", fill: { color: primColor }, align: "center", fontFace: font });
        const pmDisplay = (projectInfo?.projectManager && projectInfo.projectManager !== "N/A" && projectInfo.projectManager.trim() !== "") 
            ? projectInfo.projectManager 
            : (isArabic ? "سيتم التحديد" : "To Be Appointed");
        infoSlide.addText(pmDisplay, { x: 6.8, y: 1.9, w: 2.5, h: 0.9, fontSize: 14, bold: true, color: "333333", align: "center", valign: "middle", fontFace: font });
        
        infoSlide.addShape(pres.ShapeType.rect, { x: 0.6, y: 3.3, w: 4.2, h: 1.5, fill: { color: "FFFFFF" }, line: { color: "CBD5E1", width: 1 } });
        infoSlide.addText(isArabic ? "المقاول الرئيسي للمشروع" : "Contractor", { x: 0.6, y: 3.3, w: 4.2, h: 0.35, fontSize: 10, bold: true, color: "FFFFFF", fill: { color: "5B9BD5" }, align: "center", fontFace: font });
        infoSlide.addText(projectInfo?.contractorName || "N/A", { x: 0.7, y: 3.7, w: 4.0, h: 0.9, fontSize: 16, bold: true, color: "333333", align: "center", valign: "middle", fontFace: font });
        
        infoSlide.addShape(pres.ShapeType.rect, { x: 5.2, y: 3.3, w: 4.2, h: 1.5, fill: { color: "FFFFFF" }, line: { color: "CBD5E1", width: 1 } });
        infoSlide.addText(isArabic ? "إدارة مراقبة وجرد المستندات" : "Document Control Manager / Team", { x: 5.2, y: 3.3, w: 4.2, h: 0.35, fontSize: 10, bold: true, color: "FFFFFF", fill: { color: "5B9BD5" }, align: "center", fontFace: font });
        infoSlide.addText(projectInfo?.documentControlManager || "N/A", { x: 5.3, y: 3.7, w: 4.0, h: 0.9, fontSize: 16, bold: true, color: "333333", align: "center", valign: "middle", fontFace: font });
    }

    // ----------------------------------------------------
    // EXECUTIVE DASHBOARD & CORE KPI ANALYTICS SLIDES
    // ----------------------------------------------------
    if (isSectionSelected('metrics')) {
        if (mode === 'monthly') {
            addDividerSlide(
                pres,
                isArabic ? "ملخص مؤشرات الأداء والتحليلات الشهرية" : "Monthly Executive Dashboard & KPIs",
                isArabic ? "02 الأداء الشهري" : "02 MONTHLY PERFORMANCE",
                projectInfo, logoUrl, options
            );
            addExecutiveOverviewSlide(pres, monthlyDashboard, true, projectInfo, logoUrl, options);
            addChartsAndBottlenecksSlide(pres, monthlyDashboard, true, projectInfo, logoUrl, options);
            if (isSectionSelected('logs')) {
                addRegisterBreakdownSlide(pres, monthlyDashboard, true, projectInfo, logoUrl, options);
            }
            addRecommendationsSlide(pres, monthlyDashboard, true, projectInfo, logoUrl, options);
        } else if (mode === 'cumulative') {
            addDividerSlide(
                pres,
                isArabic ? "ملخص مؤشرات الأداء والتحليلات التراكمية" : "Cumulative Executive Dashboard & KPIs",
                isArabic ? "02 الأداء التراكمي" : "02 CUMULATIVE PERFORMANCE",
                projectInfo, logoUrl, options
            );
            addExecutiveOverviewSlide(pres, cumulativeDashboard, false, projectInfo, logoUrl, options);
            addChartsAndBottlenecksSlide(pres, cumulativeDashboard, false, projectInfo, logoUrl, options);
            if (isSectionSelected('logs')) {
                addRegisterBreakdownSlide(pres, cumulativeDashboard, false, projectInfo, logoUrl, options);
            }
            addTradeBreakdownSlides(cumulativeWorkingData, false);
            addRecommendationsSlide(pres, cumulativeDashboard, false, projectInfo, logoUrl, options);
        } else {
            // Presentation mode: Full Monthly section + Full Cumulative section
            addDividerSlide(
                pres,
                isArabic ? "ملخص مؤشرات الأداء والتحليلات الشهرية" : "Monthly Executive Dashboard & KPIs",
                isArabic ? "02 الأداء الشهري" : "02 MONTHLY PERFORMANCE",
                projectInfo, logoUrl, options
            );
            addExecutiveOverviewSlide(pres, monthlyDashboard, true, projectInfo, logoUrl, options);
            addChartsAndBottlenecksSlide(pres, monthlyDashboard, true, projectInfo, logoUrl, options);
            if (isSectionSelected('logs')) {
                addRegisterBreakdownSlide(pres, monthlyDashboard, true, projectInfo, logoUrl, options);
            }
            addTradeBreakdownSlides(monthlyWorkingData, true);
            addRecommendationsSlide(pres, monthlyDashboard, true, projectInfo, logoUrl, options);

            addDividerSlide(
                pres,
                isArabic ? "ملخص مؤشرات الأداء والتحليلات التراكمية" : "Cumulative Executive Dashboard & KPIs",
                isArabic ? "03 الأداء التراكمي" : "03 CUMULATIVE PERFORMANCE",
                projectInfo, logoUrl, options
            );
            addExecutiveOverviewSlide(pres, cumulativeDashboard, false, projectInfo, logoUrl, options);
            addChartsAndBottlenecksSlide(pres, cumulativeDashboard, false, projectInfo, logoUrl, options);
            if (isSectionSelected('logs')) {
                addRegisterBreakdownSlide(pres, cumulativeDashboard, false, projectInfo, logoUrl, options);
            }
            addTradeBreakdownSlides(cumulativeWorkingData, false);
            addRecommendationsSlide(pres, cumulativeDashboard, false, projectInfo, logoUrl, options);
        }
    }

    // ----------------------------------------------------
    // DETAILED SLIDES FOR BASE TYPES
    // ----------------------------------------------------
    baseTypes.forEach((bt, sectionIdx) => {
        if (!isSectionSelected('logs')) return;
        
        const effectiveMonthlyStart = options?.monthlyStart || options?.startDate || 'ACTIVE_PERIOD';
        const effectiveCutoffDate = options?.monthlyEnd || options?.endDate || options?.cutoffDate;
        const monthlyStats = compileStatsForBaseType(monthlyWorkingData, bt, effectiveMonthlyStart, data, effectiveCutoffDate);
        const cumulativeStats = compileStatsForBaseType(cumulativeWorkingData, bt, undefined, data, effectiveCutoffDate);
        
        if (!monthlyStats.hasData && !cumulativeStats.hasData) return;
        
        const longName = typeMap[bt] || bt;
        let sectionNumber = sectionIdx + 4;
        let sectionTitle = `${String(sectionNumber).padStart(2, '0')} ${longName}`;
        
        // 1. Section Divider with descriptive subtitle
        const sectionSubtitle = isArabic ? `سجل ومخططات أداء تقديمات ${longName}` : `Performance Log & Quality Charts for ${longName}`;
        addDividerSlide(pres, sectionSubtitle, sectionTitle, projectInfo, logoUrl, options);
        
        // Columns variables (Official Management Table: Status | Total Submittals | Rev.00 | Further Rev. | Total Sheets | Approved | Rejected | Pending)
        let cols = [
           { label: bt === 'DOC' ? (isArabic ? "السجل / التصنيف" : "Register") : (isArabic ? "التخصص الفني" : "Discipline"), key: "discipline" },
           { label: "Total Submittals", key: "TotalSubmittals" },
           { label: "Rev.00", key: "Rev00" },
           { label: "Further Rev.", key: "FurtherRev" },
           { label: "Total Sheets", key: "TotalSheets" },
           { label: "Approved", key: "Approved" },
           { label: "Rejected", key: "Rejected" },
           { label: "Pending", key: "Pending" },
        ];
        let pieLabels = ["Approved", "Rejected", "Pending"];

        if (bt === 'RFI') {
           cols = [
              { label: "Items", key: "discipline" },
              { label: "Total Rev.00", key: "Rev00" },
              { label: "Total Further Rev.", key: "FurtherRev" },
              { label: "Total", key: "Total" },
              { label: "Pending", key: "Pending" },
              { label: "Closed", key: "Closed" },
           ];
           pieLabels = ["Closed", "Pending"];
        } else if (bt === 'NCR') {
           cols = [
              { label: "Discipline", key: "discipline" },
              { label: "Unique NCRs", key: "CurrentUnique" },
              { label: "Rev.00", key: "Rev00" },
              { label: "Further Revisions", key: "FurtherRev" },
              { label: "Total Source Rows", key: "TotalRows" },
              { label: "Closed", key: "Closed" },
              { label: "Open", key: "Open" },
              { label: "Pending", key: "Pending" },
           ];
           pieLabels = ["Closed", "Open", "Pending"];
        } else if (bt === 'SOR') {
           cols = [
              { label: "Items", key: "discipline" },
              { label: "Total Rev.00", key: "Rev00" },
              { label: "Total Further Rev.", key: "FurtherRev" },
              { label: "Total", key: "Total" },
              { label: "Closed", key: "Closed" },
              { label: "Open", key: "Open" },
              { label: "Pending", key: "Pending" },
           ];
           pieLabels = ["Closed", "Open", "Pending"];
        } else if (bt === 'LTR') {
           cols = [
              { label: "Stakeholder", key: "discipline" },
              { label: "Sent", key: "Rev00" }, 
              { label: "Received", key: "FurtherRev" }, 
              { label: "Total", key: "Total" },
           ];
           pieLabels = ["Sent", "Received"];
        }

        // Slide creation helper for Monthly & Cumulative datasets
        const createPeriodSlidesForBaseType = (statsData: any, isMonthlyPeriod: boolean) => {
            if (!statsData.hasData) return;
            const periodLabel = isMonthlyPeriod ? (isArabic ? "لهذه الفترة" : "This Period") : (isArabic ? "تراكمي" : "Cumulative");
            const periodHeaderTag = isMonthlyPeriod ? "This Period" : "Cumulative";
            
            // Slide A: Table + Bar Chart
            let slideA = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
            addHeaderAndFooter(pres, slideA, `${longName} (${bt}) ${periodHeaderTag}`, projectInfo, logoUrl, options);
            
            // Add Table Layout Engine
            const layout = calculateTableLayout(cols, 5.8, false, isArabic ? 'ar' : 'en');

            if (statsData.stats.length <= 10) {
                const tableRows = buildTableData(statsData.stats, statsData.totalRow, cols, options?.fontFace, layout.headerFontSize, isArabic ? 'ar' : 'en', layout.bodyFontSize);
                slideA.addTable(tableRows, { 
                    x: 0.30, y: 1.25, w: layout.tableWidth, 
                    colW: layout.colWidths,
                    margin: [2, 1.5, 2, 1.5],
                    color: "333333", fontSize: layout.bodyFontSize,
                    border: { type: "solid", pt: 1, color: "CBD5E1" }
                });
            } else {
                // Paginate long discipline list: Slide A shows first 10 rows
                const firstChunk = statsData.stats.slice(0, 10);
                const tableRowsA = buildTableData(firstChunk, null, cols, options?.fontFace, layout.headerFontSize, isArabic ? 'ar' : 'en', layout.bodyFontSize);
                slideA.addTable(tableRowsA, { 
                    x: 0.30, y: 1.25, w: layout.tableWidth, 
                    colW: layout.colWidths,
                    margin: [2, 1.5, 2, 1.5],
                    color: "333333", fontSize: layout.bodyFontSize,
                    border: { type: "solid", pt: 1, color: "CBD5E1" }
                });

                // Continuation slide for remaining disciplines + Total row
                const remainingRows = statsData.stats.slice(10);
                let slideACont = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
                const contTitle = `${longName} (${bt}) ${periodHeaderTag} (Continued)`;
                addHeaderAndFooter(pres, slideACont, contTitle, projectInfo, logoUrl, options);

                const tableRowsCont = buildTableData(remainingRows, statsData.totalRow, cols, options?.fontFace, layout.headerFontSize, isArabic ? 'ar' : 'en', layout.bodyFontSize);
                slideACont.addTable(tableRowsCont, { 
                    x: 0.30, y: 1.25, w: layout.tableWidth, 
                    colW: layout.colWidths,
                    margin: [2, 1.5, 2, 1.5],
                    color: "333333", fontSize: layout.bodyFontSize,
                    border: { type: "solid", pt: 1, color: "CBD5E1" }
                });
            }
            
            // Add Native Stacked Column Chart
            const chartVal1Label = bt === 'LTR' ? "Sent" : "Rev.00 Rows";
            const chartVal2Label = bt === 'LTR' ? "Received" : "Further Rev. Rows";
            let barChartData = [
                {
                    name: chartVal1Label,
                    labels: statsData.stats.map((s: any) => s.discipline),
                    values: statsData.stats.map((s: any) => Number(s.Rev00Rows ?? s.Rev00) || 0)
                },
                {
                    name: chartVal2Label,
                    labels: statsData.stats.map((s: any) => s.discipline),
                    values: statsData.stats.map((s: any) => Number(s.FurtherRevRows ?? s.FurtherRev) || 0)
                }
            ];
            
            slideA.addChart(pres.ChartType.bar, barChartData, {
                x: 6.18, y: 1.25, w: 3.52, h: 3.65,
                barDir: "col",
                barGrouping: "stacked",
                showLegend: true,
                legendPos: "b",
                legendFontSize: 8.5,
                catAxisLabelFontSize: 8.5,
                chartColors: ["2F75B5", "BDD7EE"],
                valGridLine: { color: "E2E8F0" },
                showValue: false
            });

            // Slide B: 3x2 Grid of Pie Charts
            let slideB = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
            addHeaderAndFooter(pres, slideB, `${longName} (${bt}) ${periodHeaderTag}`, projectInfo, logoUrl, options);
            
            // Centered Section Header inside slideB
            slideB.addText(bt === 'LTR' ? "Correspondence Type Distribution" : `${bt} Quality Approval (${periodLabel})`, { x: 0.5, y: 1.05, w: 9.0, h: 0.3, fontSize: 12, bold: true, color: "1E3A5F", align: "center" });

            // Construct 3x2 Grid
            statsData.stats.slice(0, 6).forEach((s: any, idx: number) => {
                const colIdx = idx % 3;
                const rowIdx = Math.floor(idx / 3);
                const posX = 0.5 + colIdx * 3.0; // Column positions: 0.5, 3.5, 6.5
                const posY = 1.35 + rowIdx * 1.85; // Row positions: 1.35, 3.2

                // Discipline name
                slideB.addText(s.discipline, { x: posX, y: posY, w: 2.6, h: 0.25, fontSize: 10, bold: true, color: "1E3A5F", align: "center" });
                
                let pieDataValues: number[] = [];
                let pieLabelsList: string[] = [];
                let colors: string[] = [];

                if (pieLabels.length === 4) {
                    pieDataValues = [Number(s.Approved) || 0, Number(s.RejectedOpen) || 0, Number(s.RejectedClosed) || 0, Number(s.Pending) || 0];
                    pieLabelsList = ["Approved", "Rej. Open", "Rej. Closed", "Pending"];
                    colors = ["70AD47", "F43F5E", "B91C1C", "FFC000"];
                } else if (pieLabels.length === 2 && pieLabels[0] === "Closed") {
                    pieDataValues = [Number(s.Closed) || 0, Number(s.Pending) || 0];
                    pieLabelsList = ["Closed", "Pending"];
                    colors = ["70AD47", "FFC000"];
                } else if (pieLabels.length === 3 && pieLabels[1] === "Open") {
                    pieDataValues = [Number(s.Closed) || 0, Number(s.Open) || 0, Number(s.Pending) || 0];
                    pieLabelsList = ["Closed", "Open", "Pending"];
                    colors = ["70AD47", "C00000", "FFC000"];
                } else if (pieLabels.length === 2 && pieLabels[0] === "Sent") {
                    pieDataValues = [Number(s.Rev00) || 0, Number(s.FurtherRev) || 0];
                    pieLabelsList = ["Sent", "Received"];
                    colors = ["5B9BD5", "ED7D31"];
                } else {
                    pieDataValues = [Number(s.Approved) || 0, Number(s.Rejected ?? ((Number(s.RejectedOpen) || 0) + (Number(s.RejectedClosed) || 0))), Number(s.Pending) || 0];
                    pieLabelsList = ["Approved", "Rejected", "Pending"];
                    colors = ["70AD47", "C00000", "FFC000"];
                }

                                const pieTotal = pieDataValues.reduce((acc, curr) => acc + curr, 0);
                const isAllZero = (pieTotal === 0);

                // FIX (2026-09-03): previously faked all-zero data as [1,1,1,...] so the chart
                // library had something to render — this drew a convincing, evenly-split pie
                // chart with real-looking percentages (e.g. 33%/33%/33%) for disciplines that
                // have ZERO actual records, directly contradicting the data table on the
                // preceding slide. A discipline with no data now gets a "No Data" label instead
                // of a fabricated chart.
                if (isAllZero) {
                    slideB.addText("No Data", {
                        x: posX, y: posY + 0.25, w: 2.6, h: 1.45,
                        fontSize: 11, color: "999999", align: "center", valign: "middle", italic: true
                    });
                } else {
                    let finalPieData = [
                        { name: "Status", labels: pieLabelsList, values: pieDataValues }
                    ];
                    const filteredLabels: string[] = [];
                    const filteredValues: number[] = [];
                    const filteredColors: string[] = [];
                    finalPieData[0].values.forEach((v, vIdx) => {
                        if (v > 0) {
                            filteredValues.push(v);
                            filteredLabels.push(finalPieData[0].labels[vIdx]);
                            filteredColors.push(colors[vIdx]);
                        }
                    });
                    finalPieData[0].values = filteredValues;
                    finalPieData[0].labels = filteredLabels;
                    colors = filteredColors;

                    // Native pie chart integration
                    slideB.addChart(pres.ChartType.pie, finalPieData, {
                        x: posX, y: posY + 0.25, w: 2.6, h: 1.45,
                        showLegend: true,
                        legendPos: "b",
                        legendFontSize: 7,
                        chartColors: colors,
                        showValue: false,
                        showPercent: true
                  });
                }
            });
        };

        // Determine which period slides to generate based on requested mode
        if (mode === 'monthly') {
            createPeriodSlidesForBaseType(monthlyStats, true);
        } else if (mode === 'cumulative') {
            createPeriodSlidesForBaseType(cumulativeStats, false);
        } else {
            createPeriodSlidesForBaseType(monthlyStats, true);
            createPeriodSlidesForBaseType(cumulativeStats, false);
        }
    });

    // ----------------------------------------------------
    // REJECTED ITEMS SECTION (PART II: DETAILED ANALYTICS DOSSIER)
    // ----------------------------------------------------
    if (isSectionSelected('rejected')) {
        const presRejectedPageSize = options?.rejectedPageSize || 14;
        const showRefCol = options?.showRefCol !== false;
        const showTradeCol = options?.showTradeCol !== false;
        const showRemarksCol = options?.showRemarksCol !== false;

        // Deduplicate items strictly by docNo / id and sort strictly monotonically descending by delayDays
        const seenRejectedRefs = new Set<string>();
        const targetRejectedDataset = mode === 'monthly' ? monthlyWorkingData : cumulativeWorkingData;
        const latestRejectedRevMap = processRevisionEngine(
            targetRejectedDataset.filter(d => !isExcludedRow(d) && !d.documentType?.includes('LTR')),
            cutoffDate
        );
        const presRejectedItems = targetRejectedDataset
            .filter(d => !isExcludedRow(d) && d.workflowStage === 'Rejected' && !d.documentType?.includes('LTR'))
            .filter(d => {
                const refKey = (d.docNo || d.id || `${d.documentType}-${d.trade}-${d.rev}`).toUpperCase().trim();
                if (seenRejectedRefs.has(refKey)) return false;
                seenRejectedRefs.add(refKey);
                return true;
            })
            .map(d => {
                const latestGroup = latestRejectedRevMap.get(getDocumentIdentityKey(d));
                const latestCat = latestGroup ? getStatusCodeCategory(latestGroup.latest) : getStatusCodeCategory(d);
                return Object.assign({}, d, { _isCurrentlyActiveOpen: latestCat === 'REJECTED_OPEN' });
            })
            .sort((a, b) => (b.delayDays || 0) - (a.delayDays || 0));

        const allRejectedPages: SubmittalRow[][] = [];
        for (let i = 0; i < presRejectedItems.length; i += presRejectedPageSize) {
            allRejectedPages.push(presRejectedItems.slice(i, i + presRejectedPageSize));
        }

        const isExecutiveOnly = options?.deckType === 'executive' || options?.executiveOnly === true;
        const rejectedPages = isExecutiveOnly ? allRejectedPages.slice(0, 2) : allRejectedPages;

        // Architectural separation: Part II Detailed Analytics Dossier
        addDividerSlide(
            pres,
            isArabic ? "الملف التحليلي وسجلات التدقيق التاريخية الشاملة" : "Detailed Analytics Dossier & Complete Historical Registers",
            isArabic ? "القسم الثاني: الملف التحليلي التفصيلي" : "PART II: DETAILED ANALYTICS DOSSIER",
            projectInfo,
            logoUrl,
            options
        );

        const sectionNumRejected = baseTypes.length + 5;
        addDividerSlide(
            pres,
            isArabic ? "سجلات ووقائع الرفض التاريخية (إجراء المقاول)" : "Historical Rejection Events & Rows (Contractor Action)",
            `${String(sectionNumRejected).padStart(2, '0')} HISTORICAL REJECTION EVENTS / ROWS`,
            projectInfo,
            logoUrl,
            options
        );

        if (rejectedPages.length === 0) {
            let slide: any = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
            addHeaderAndFooter(pres, slide, "HISTORICAL REJECTION EVENTS / ROWS", projectInfo, logoUrl, options);
            slide.addText(isArabic ? "لا توجد وقائع رفض تاريخية" : "No Rejection Events", { x: 1.0, y: 2.2, w: 8, h: 0.6, fontSize: 24, bold: true, color: "7A1515", align: "center", rtl: isArabic });
            slide.addText(isArabic ? "لا توجد مستندات في حالة مرفوض/مفتوح حالياً." : "No submittals are currently in Rejected/Open status.", { x: 1.0, y: 2.9, w: 8, h: 0.4, fontSize: 14, color: "666666", align: "center", rtl: isArabic });
        } else {
            rejectedPages.forEach((pageData, pageIdx) => {
                let slide = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
                const slideHeaderTitle = isArabic
                    ? (pageIdx > 0 ? "سجلات الرفض التاريخية (متابعة)" : "سجلات الرفض التاريخية")
                    : (pageIdx > 0 ? "HISTORICAL REJECTION EVENTS / ROWS (CONTINUED)" : "HISTORICAL REJECTION EVENTS / ROWS");
                addHeaderAndFooter(pres, slide, slideHeaderTitle, projectInfo, logoUrl, options);
                
                // Slide title with page indication and explicit grain labeling
                const totalCountLabel = presRejectedItems.length;
                const pageTitle = isArabic 
                    ? `أعلى سجلات ووقائع الرفض التاريخية حسب مدة التأخير (إجمالي وقائع الرفض: ${totalCountLabel}) - صفحة ${pageIdx + 1} من ${rejectedPages.length}${pageIdx > 0 ? " (متابعة)" : ""}` 
                    : `Historical Rejection Events / Rows by Delay (Total: ${totalCountLabel}) - Page ${pageIdx + 1} of ${rejectedPages.length}${pageIdx > 0 ? " (Continued)" : ""}`;
                slide.addText(pageTitle, { x: 0.5, y: 1.0, w: 9.0, h: 0.35, fontSize: 13, bold: true, color: "7A1515" });
                
                // Build Table with repeated header
                let tableDataRows: any[] = [];
                // Headers row
                let headersRow: any[] = [
                    { text: isArabic ? "م" : "No.", options: { bold: true, fill: "7A1515", color: "FFFFFF", align: "center" } },
                    { text: isArabic ? "نوع الوثيقة" : "Type of Documents", options: { bold: true, fill: "7A1515", color: "FFFFFF", align: "center" } }
                ];
                if (showRefCol) headersRow.push({ text: isArabic ? "الرقم المرجعي" : "Ref / Link", options: { bold: true, fill: "7A1515", color: "FFFFFF", align: "center" } });
                if (showTradeCol) headersRow.push({ text: isArabic ? "التخصص" : "Trade", options: { bold: true, fill: "7A1515", color: "FFFFFF", align: "center" } });
                if (showRemarksCol) headersRow.push({ text: isArabic ? "مدة التأخير" : "Delay Days", options: { bold: true, fill: "7A1515", color: "FFFFFF", align: "center" } });
                tableDataRows.push(headersRow);

                // Body rows
                pageData.forEach((row, i) => {
                    const rowNo = pageIdx * presRejectedPageSize + i + 1;
                    const isEven = i % 2 === 1;
                    const fillBg = isEven ? "FFF5F5" : "FFFFFF";

                    let bodyRow: any[] = [
                        { text: String(rowNo), options: { fill: fillBg, align: "center" } },
                        { text: String(row.documentType || "-"), options: { fill: fillBg, align: "center", bold: true, color: "7A1515" } }
                    ];
                    if (showRefCol) bodyRow.push({ text: String(row.docNo || "-"), options: { fill: fillBg, align: "center" } });
                    if (showTradeCol) bodyRow.push({ text: String(row.trade || "-"), options: { fill: fillBg, align: "center" } });
                    if (showRemarksCol) {
                        const isActive = Boolean((row as any)._isCurrentlyActiveOpen);
                        const statusTag = isActive
                            ? (isArabic ? "مرفوض مفتوح نشط" : "Active Open")
                            : (isArabic ? "حدث تاريخي (مغلق/محدّث)" : "Historical (Later Resolved)");
                        const remarkText = row.delayDays
                            ? (isArabic ? `${statusTag} — ${row.delayDays} يوم` : `${statusTag} — ${row.delayDays}d`)
                            : statusTag;
                        bodyRow.push({ text: remarkText, options: { fill: fillBg, align: "center", color: isActive ? "C00000" : "475569", bold: isActive } });
                    }
                    tableDataRows.push(bodyRow);
                });

                let colW: number[] = [];
                if (showRefCol && showTradeCol && showRemarksCol) {
                    colW = [0.6, 1.5, 3.2, 1.5, 2.2];
                } else {
                    const count = 2 + (showRefCol ? 1 : 0) + (showTradeCol ? 1 : 0) + (showRemarksCol ? 1 : 0);
                    colW = Array(count).fill(9.0 / count);
                }

                slide.addTable(tableDataRows, {
                    x: 0.5, y: 1.45, w: 9.0,
                    colW: colW,
                    margin: [2, 2, 2, 2],
                    color: "333333", fontSize: 8.5,
                    border: { type: "solid", pt: 1, color: "CBD5E1" }
                });
            });
        }
    }

    // ----------------------------------------------------
    // PENDING ITEMS SECTION
    // ----------------------------------------------------
    if (isSectionSelected('pending')) {
        const presPendingPageSize = options?.pendingPageSize || 14;
        const showRefCol = options?.showRefCol !== false;
        const showTradeCol = options?.showTradeCol !== false;
        const showRemarksCol = options?.showRemarksCol !== false;

        // Evaluate latest valid revision per document with canonical cutoffDate and SLA settings
        const targetPendingDataset = mode === 'monthly' ? monthlyWorkingData : cumulativeWorkingData;
        const pendingRevMap = processRevisionEngine(
            targetPendingDataset.filter(d => !isExcludedRow(d) && !d.documentType?.includes('LTR')),
            cutoffDate
        );
        const presPendingItems = Array.from(pendingRevMap.values())
            .map(g => g.latest)
            .filter(d => getStatusCodeCategory(d) === 'PENDING' && isEntityOverdue(d, cutoffDate, projectInfo))
            .sort((a, b) => (b.delayDays || 0) - (a.delayDays || 0));

        const allPendingPages: SubmittalRow[][] = [];
        for (let i = 0; i < presPendingItems.length; i += presPendingPageSize) {
            allPendingPages.push(presPendingItems.slice(i, i + presPendingPageSize));
        }

        const isExecutiveOnly = options?.deckType === 'executive' || options?.executiveOnly === true;
        const pendingPages = isExecutiveOnly ? allPendingPages.slice(0, 2) : allPendingPages;

        const sectionNumPending = baseTypes.length + 6;
        addDividerSlide(pres, isArabic ? "الوثائق تحت المراجعة المتأخرة (إجراء الاستشاري)" : "Items Requiring Response (Consultant Action)", `${String(sectionNumPending).padStart(2, '0')} PENDING ITEMS`, projectInfo, logoUrl, options);

        if (pendingPages.length === 0) {
            let slide: any = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
            addHeaderAndFooter(pres, slide, "PENDING ITEMS", projectInfo, logoUrl, options);
            slide.addText(isArabic ? "لا توجد معلقات متأخرة" : "No Pending Items", { x: 1.0, y: 2.2, w: 8, h: 0.6, fontSize: 24, bold: true, color: "0A192F", align: "center", rtl: isArabic });
            slide.addText(isArabic ? "كل المستندات المعلقة مغلقة بالكامل." : "All pending documents are closed.", { x: 1.0, y: 2.9, w: 8, h: 0.4, fontSize: 14, color: "666666", align: "center", rtl: isArabic });
        } else {
            pendingPages.forEach((pageData, pageIdx) => {
                let slide = pres.addSlide({ masterName: "STRUCTUSIGHT_MASTER" });
                const slideHeaderTitle = isArabic
                    ? (pageIdx > 0 ? "الوثائق المعلقة (متابعة)" : "الوثائق المعلقة")
                    : (pageIdx > 0 ? "PENDING ITEMS (CONTINUED)" : "PENDING ITEMS");
                addHeaderAndFooter(pres, slide, slideHeaderTitle, projectInfo, logoUrl, options);
                
                // Slide title with page indication and explicit grain labeling
                const totalPendingCount = presPendingItems.length;
                const pageTitle = isArabic 
                    ? `المعلقات المتأخرة (قيد المراجعة - إجمالي: ${totalPendingCount}) - صفحة ${pageIdx + 1} من ${pendingPages.length}${pageIdx > 0 ? " (متابعة)" : ""}` 
                    : `Pending Review Items Overdue by SLA (Total: ${totalPendingCount}) - Page ${pageIdx + 1} of ${pendingPages.length}${pageIdx > 0 ? " (Continued)" : ""}`;
                slide.addText(pageTitle, { x: 0.5, y: 1.0, w: 9.0, h: 0.35, fontSize: 13, bold: true, color: "0A192F" });
                
                // Build Table with repeated header
                let tableDataRows: any[] = [];
                // Headers row
                let headersRow: any[] = [
                    { text: isArabic ? "م" : "No.", options: { bold: true, fill: "0A192F", color: "FFFFFF", align: "center" } },
                    { text: isArabic ? "نوع الوثيقة" : "Type of Documents", options: { bold: true, fill: "0A192F", color: "FFFFFF", align: "center" } }
                ];
                if (showRefCol) headersRow.push({ text: isArabic ? "الرقم المرجعي" : "Ref / Link", options: { bold: true, fill: "0A192F", color: "FFFFFF", align: "center" } });
                if (showTradeCol) headersRow.push({ text: isArabic ? "التخصص" : "Trade", options: { bold: true, fill: "0A192F", color: "FFFFFF", align: "center" } });
                if (showRemarksCol) headersRow.push({ text: isArabic ? "مدة التأخير" : "Delay Days", options: { bold: true, fill: "0A192F", color: "FFFFFF", align: "center" } });
                tableDataRows.push(headersRow);

                // Body rows
                pageData.forEach((row, i) => {
                    const rowNo = pageIdx * presPendingPageSize + i + 1;
                    const isEven = i % 2 === 1;
                    const fillBg = isEven ? "F8FAFC" : "FFFFFF";

                    let bodyRow: any[] = [
                        { text: String(rowNo), options: { fill: fillBg, align: "center" } },
                        { text: String(row.documentType || "-"), options: { fill: fillBg, align: "center", bold: true, color: "0A192F" } }
                    ];
                    if (showRefCol) bodyRow.push({ text: String(row.docNo || "-"), options: { fill: fillBg, align: "center" } });
                    if (showTradeCol) bodyRow.push({ text: String(row.trade || "-"), options: { fill: fillBg, align: "center" } });
                    if (showRemarksCol) {
                        const rowSla = resolveSLAThresholdDays(row, projectInfo);
                        bodyRow.push({ text: isArabic ? `${row.delayDays} يوم منقضٍ (متأخر عن SLA ${rowSla}ي)` : `${row.delayDays}d elapsed (past ${rowSla}d SLA)`, options: { fill: fillBg, align: "center", color: "C00000", bold: true } });
                    }
                    tableDataRows.push(bodyRow);
                });

                let colW: number[] = [];
                if (showRefCol && showTradeCol && showRemarksCol) {
                    colW = [0.6, 1.5, 3.2, 1.5, 2.2];
                } else {
                    const count = 2 + (showRefCol ? 1 : 0) + (showTradeCol ? 1 : 0) + (showRemarksCol ? 1 : 0);
                    colW = Array(count).fill(9.0 / count);
                }

                slide.addTable(tableDataRows, {
                    x: 0.5, y: 1.45, w: 9.0,
                    colW: colW,
                    margin: [2, 2, 2, 2],
                    color: "333333", fontSize: 8.5,
                    border: { type: "solid", pt: 1, color: "CBD5E1" }
                });
            });
        }
    }

    // Thank you Slide
    if (isSectionSelected('thanks')) {
        addDividerSlide(pres, isArabic ? "فريق مراقبة وجودة الوثائق" : "Document Control Team", isArabic ? "شكراً لكم" : "Thanks", projectInfo, logoUrl, options);
    }

    // Ensure at least one slide is present even if all sections were deselected
    if ((pres as any).slides && (pres as any).slides.length === 0) {
        addDividerSlide(pres, reportTitleMain, reportSubtitle, projectInfo, logoUrl, options);
    }

    // Slice slide ranges if custom range is requested (mutate internal _slides / splice since pres.slides is getter-only in PptxGenJS v4)
    if (options?.slideRangeStart !== undefined || options?.slideRangeEnd !== undefined) {
        const slidesArr: any[] = (pres as any)._slides || (pres as any).slides;
        if (Array.isArray(slidesArr) && slidesArr.length > 0) {
            const startIdx = Math.max(0, Math.min(slidesArr.length - 1, (options.slideRangeStart || 1) - 1));
            const endIdx = Math.max(startIdx + 1, Math.min(slidesArr.length, options.slideRangeEnd || slidesArr.length));
            const sliced = slidesArr.slice(startIdx, endIdx);
            if (sliced.length > 0) {
                sliced.forEach((s: any, idx: number) => {
                    s._slideNum = idx + 1;
                    s._slideId = idx + 256;
                    s._rId = idx + 2;
                });
                if (Array.isArray((pres as any)._slides)) {
                    (pres as any)._slides = sliced;
                } else {
                    slidesArr.splice(0, slidesArr.length, ...sliced);
                }
            }
        }
    }

    const outputFilename = mode === 'monthly' 
        ? `StructuSight-monthly-${new Date().toISOString().split('T')[0]}.pptx` 
        : (mode === 'presentation' 
            ? `StructuSight-Presentation-${new Date().toISOString().split('T')[0]}.pptx` 
            : `StructuSight-cumulative-${new Date().toISOString().split('T')[0]}.pptx`);

    await pres.writeFile({ fileName: outputFilename });
    return pres;
};

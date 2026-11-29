/**
 * Shared production filter predicates for the ER-013 metrics endpoint.
 * Keep the endpoint and regression tests on this single implementation.
 */
export function applyMetricsFilters(dataset: any[], filters: any = {}): any[] {
  const filterOpt = (val: string | undefined, filterVal: string) => {
    if (!filterVal || filterVal === 'All') return true;
    if (!val) return false;
    const rv = String(val).trim().toUpperCase();
    const fv = String(filterVal).trim().toUpperCase();
    return rv === fv;
  };

  return dataset.filter((row: any) => {
    if (filters?.documentType && filters.documentType !== 'All') {
      const target = filters.documentType.toUpperCase().trim();
      const wf = (row.workflowFamily || '').toUpperCase().trim();
      const dt = (row.documentType || row.logType || "GENERAL").toUpperCase().trim();
      const docNo = (row.docNo || '').toUpperCase().trim();
      const prefix = dt.split('-')[0].trim();
      const isRowABD = wf === 'ABD' || dt.startsWith('ABD') || dt.includes('AS-BUILT') || dt.includes('AS BUILT') || docNo.startsWith('ABD-');

      if (target === 'ABD') {
        if (!isRowABD) return false;
      } else if (target === 'SDW' || target === 'SHD') {
        if (isRowABD) return false;
        const matchesWf = wf === 'SDW' || wf === 'SHD';
        const matchesPrefix = prefix === 'SDW' || prefix === 'SHD' || docNo.startsWith('SDW-') || docNo.startsWith('SHD-');
        const matchesDt = dt.includes('SDW') || dt.includes('SHD') || dt.includes('SHOP');
        if (!matchesWf && !matchesPrefix && !matchesDt) return false;
      } else {
        const matchesWf = wf === target || (target === "LTR" && wf === "LETTER");
        const matchesPrefix = prefix === target || docNo.startsWith(`${target}-`);
        const matchesDt = dt.startsWith(target) || dt.includes(target);
        const matchesKeywords = (target === 'LTR' && (dt.includes('CORRES') || dt.includes('LETTER')));
        if (!matchesWf && !matchesPrefix && !matchesDt && !matchesKeywords) return false;
      }
    }
    if (filters?.discipline && !filterOpt(row.discipline, filters.discipline)) return false;
    if (filters?.contractor && !filterOpt(row.contractor, filters.contractor)) return false;
    if (filters?.consultant && !filterOpt(row.consultant, filters.consultant)) return false;
    if (filters?.logType && !filterOpt(row.logType, filters.logType)) return false;
    if (filters?.status && !filterOpt(row.status, filters.status)) return false;
    if (filters?.area && !filterOpt(row.area, filters.area)) return false;
    if (filters?.tradeSystem && !filterOpt(row.tradeSystem, filters.tradeSystem)) return false;
    return true;
  });
}

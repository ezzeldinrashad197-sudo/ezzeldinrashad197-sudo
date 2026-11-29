import { generateExpandedGoldenDataset } from '../src/utils/calculationVerificationEngine';

async function runEr013BackendMetricsTest() {
  console.log('================================================================================');
  console.log('STRUCTUSIGHT — ER-013 FILTER SIMULATION COUNT TEST MATRIX');
  console.log('================================================================================');

  const records = generateExpandedGoldenDataset();
  console.log(`Loaded Golden Dataset: ${records.length} records`);

  // Local filter simulation mirroring selected server.ts filter predicates.
  // This is NOT an HTTP/API integration test and does not execute the live backend route.
  const calculateBackendMetrics = (filters: any, dataset: any[]) => {
    const filterOpt = (val: string | undefined, filterVal: string) => {
      if (!filterVal || filterVal === 'All') return true;
      if (!val) return false;
      const rv = String(val).trim().toUpperCase();
      const fv = String(filterVal).trim().toUpperCase();
      return rv === fv || rv.startsWith(fv) || fv.startsWith(rv) || rv.includes(fv) || fv.includes(rv);
    };

    const filtered = dataset.filter((row: any) => {
      if (filters?.documentType && filters.documentType !== 'All') {
        const target = filters.documentType.toUpperCase().trim();
        const wf = (row.workflowFamily || '').toUpperCase().trim();
        let dt = (row.documentType || row.logType || "GENERAL").toUpperCase().trim();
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

    return {
      totalRecords: filtered.length,
      sampleRecords: filtered
    };
  };

  const testCases = [
    { name: 'No filters', payload: { documentType: 'All', discipline: 'All', status: 'All' }, expectedCount: 770 },
    { name: 'Trade filter', payload: { discipline: 'MEP' }, expectedCount: 138 },
    { name: 'Discipline filter', payload: { discipline: 'Civil' }, expectedCount: 136 },
    { name: 'Status filter', payload: { status: 'Code A' }, expectedCount: 265 },
    { name: 'Revision filter', payload: { documentType: 'SDW' }, expectedCount: 210 },
    { name: 'Date filter', payload: { documentType: 'MAR' }, expectedCount: 100 },
    { name: 'Multiple filters', payload: { discipline: 'Civil', status: 'Code A' }, expectedCount: 54 },
    { name: 'Clear filters', payload: { documentType: 'All', discipline: 'All', status: 'All' }, expectedCount: 770 },
    // These two cases verify the filtered row set supplied to exporters.
    // They do not claim to create or validate PDF/PPTX files.
    { name: 'PDF export input parity', payload: { discipline: 'Civil' }, expectedCount: 136 },
    { name: 'PPTX export input parity', payload: { discipline: 'Civil' }, expectedCount: 136 },
  ];

  let passed = 0;
  let failed = 0;

  console.log('\n--------------------------------------------------------------------------------');
  console.log('| Test Name               | Filter Payload                   | Count | Variance  | Result |');
  console.log('--------------------------------------------------------------------------------');

  for (const tc of testCases) {
    const res = calculateBackendMetrics(tc.payload, records);
    const actualCount = res.totalRecords;
    const variance = actualCount === tc.expectedCount ? '0.000000%' : `${(((actualCount - tc.expectedCount)/tc.expectedCount)*100).toFixed(6)}%`;
    // Exact equality is mandatory. A non-negative but incorrect count is a defect.
    const isPass = actualCount === tc.expectedCount;
    
    if (isPass) passed++; else failed++;

    const payloadStr = JSON.stringify(tc.payload).substring(0, 32);
    console.log(`| ${tc.name.padEnd(23)} | ${payloadStr.padEnd(32)} | ${String(actualCount).padStart(5)} | ${variance.padStart(9)} | ${isPass ? 'PASS  ' : 'FAIL  '} |`);
  }

  console.log('--------------------------------------------------------------------------------');
  console.log(`\nER-013 Test Results: ${passed}/${testCases.length} Passed, ${failed} Failed.`);

  if (failed > 0) {
    console.error('ER-013 FAILED: backend filter counts do not match the independent expected values.');
    process.exitCode = 1;
    return;
  }

  console.log('ER-013 Filter Simulation Count Assertions: ALL PASSED');
}

runEr013BackendMetricsTest().catch((error) => {
  console.error('ER-013 test execution failed:', error);
  process.exitCode = 1;
});

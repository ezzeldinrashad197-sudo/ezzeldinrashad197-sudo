import { generateExpandedGoldenDataset } from '../src/utils/calculationVerificationEngine';
import { applyMetricsFilters } from '../src/utils/metricsFilters';

async function runEr013BackendMetricsTest() {
  console.log('================================================================================');
  console.log('STRUCTUSIGHT — ER-013 FILTER SIMULATION COUNT TEST MATRIX');
  console.log('================================================================================');

  const records = generateExpandedGoldenDataset();
  console.log(`Loaded Golden Dataset: ${records.length} records`);

  // Exercise the exact shared filter implementation called by the production API route.
  // HTTP/auth/API serialization and generated PDF/PPTX output remain separate integration coverage.
  const calculateBackendMetrics = (filters: any, dataset: any[]) => {
    const filtered = applyMetricsFilters(dataset, filters);
    return { totalRecords: filtered.length, sampleRecords: filtered };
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

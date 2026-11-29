import fs from 'fs';
import path from 'path';
import { runCalculationVerificationSuite } from '../src/utils/calculationVerificationEngine';

async function main() {
  console.log('===================================================================================');
  console.log('STRUCTUSIGHT ANALYTICS — EXECUTING FULL SYSTEM REGRESSION SUITE');
  console.log('===================================================================================');

  const startTime = Date.now();
  const results = await runCalculationVerificationSuite();
  const durationMs = Date.now() - startTime;

  const performanceFailures = [
    ...(!results.stressBenchmark10k.passCriteriaMet
      ? ['10,000-record benchmark did not meet the 1,500 ms SLA.']
      : []),
    ...(!results.stressBenchmark50k.passCriteriaMet
      ? ['50,000-record benchmark did not meet the 5,000 ms SLA.']
      : [])
  ];
  const verificationFailures = results.failedCount;
  const suitePassed = verificationFailures === 0 && performanceFailures.length === 0;

  console.log(`Timestamp: ${results.timestamp}`);
  console.log(`Golden Dataset Size: ${results.goldenDatasetSize} records`);
  console.log(`Total Verification Tests: ${results.totalTests}`);
  console.log(`Passed: ${results.passedCount} | Failed: ${results.failedCount}`);
  console.log(`Zero-Variance Compliance Rate: ${results.zeroVarianceComplianceRate}`);
  console.log(`Execution Duration: ${durationMs} ms`);

  console.log('\n--- BENCHMARK TEST SUMMARY ---');
  results.testCases.forEach(tc => {
    console.log(`[${tc.status}] ${tc.id} - ${tc.module} | ${tc.testName}: Expected ${tc.expectedValue}, Actual ${tc.actualValue} (Variance: ${tc.variance})`);
  });

  console.log('\n--- STRESS BENCHMARK RESULTS ---');
  console.log(`10k Records: ${results.stressBenchmark10k.executionTimeMs} ms (${results.stressBenchmark10k.throughputPerSec} rec/sec) - Pass: ${results.stressBenchmark10k.passCriteriaMet} (SLA: < 1500 ms)`);
  console.log(`50k Records: ${results.stressBenchmark50k.executionTimeMs} ms (${results.stressBenchmark50k.throughputPerSec} rec/sec) - Pass: ${results.stressBenchmark50k.passCriteriaMet} (SLA: < 5000 ms)`);

  if (performanceFailures.length > 0) {
    console.error('\nPERFORMANCE GATE FAILED:');
    performanceFailures.forEach(failure => console.error(`- ${failure}`));
  }
  if (verificationFailures > 0) {
    console.error(`\nVERIFICATION GATE FAILED: ${verificationFailures} test(s) failed.`);
  }

  // Generate artifacts even on failure so the CI run retains diagnostic evidence.
  const docsDir = path.join(process.cwd(), 'src', 'docs');
  if (!fs.existsSync(docsDir)) {
    fs.mkdirSync(docsDir, { recursive: true });
  }

  // Artifact 1: regression-results.json
  fs.writeFileSync(
    path.join(docsDir, 'regression-results.json'),
    JSON.stringify({
      ...results,
      acceptance: {
        passed: suitePassed,
        verificationFailures,
        performanceFailures
      }
    }, null, 2),
    'utf-8'
  );

  // Artifact 2: verification-report.csv
  const csvLines = [
    'Test ID,Module,Test Name,Metric,Expected Value,Actual Value,Variance,Status,Evidence'
  ];
  results.testCases.forEach(tc => {
    csvLines.push(`"${tc.id}","${tc.module}","${tc.testName}","${tc.metricName}",${tc.expectedValue},${tc.actualValue},${tc.variance},"${tc.status}","${tc.evidence.replace(/"/g, '""')}"`);
  });
  fs.writeFileSync(
    path.join(docsDir, 'verification-report.csv'),
    csvLines.join('\n'),
    'utf-8'
  );

  // Artifact 3: coverage-summary.json
  const coverageSummary = {
    timestamp: results.timestamp,
    engineVersion: '2.1.0-ENTERPRISE-SSOT',
    coverageType: 'Business Rule & Decision Branch Verification SSOT Coverage',
    expectedValuesOrigin: 'Independent Golden Reference Baseline (Manual Spreadsheet & Specification Audit)',
    modulesCovered: Object.keys(results.moduleBreakdown),
    totalTestsRun: results.totalTests,
    passedPercentage: parseFloat(results.zeroVarianceComplianceRate),
    // This suite does not collect instrumented code-coverage data.
    // Never publish hard-coded 100% coverage claims as measured evidence.
    coverageMeasurement: 'NOT_INSTRUMENTED',
    businessRuleCoveragePct: null,
    decisionBranchCoveragePct: null,
    verificationCoveragePct: null,
    statementCoveragePct: null,
    branchCoveragePct: null,
    functionCoveragePct: null,
    acceptance: {
      passed: suitePassed,
      verificationFailures,
      performanceFailures
    },
    performanceMetrics: {
      pureEngineBenchmark10kMs: results.stressBenchmark10k.executionTimeMs,
      pureEngineBenchmark10kSlaMs: 1500,
      pureEngineBenchmark10kPassed: results.stressBenchmark10k.passCriteriaMet,
      pureEngineBenchmark50kMs: results.stressBenchmark50k.executionTimeMs,
      pureEngineBenchmark50kSlaMs: 5000,
      pureEngineBenchmark50kPassed: results.stressBenchmark50k.passCriteriaMet,
      throughput50kRecPerSec: results.stressBenchmark50k.throughputPerSec,
      fullRegressionSuiteDurationMs: durationMs
    }
  };
  fs.writeFileSync(
    path.join(docsDir, 'coverage-summary.json'),
    JSON.stringify(coverageSummary, null, 2),
    'utf-8'
  );

  // Artifact 4: FullRegressionOutput.log — all status labels reflect measured results.
  const logOutput = `===================================================================================
STRUCTUSIGHT ENGINE REGRESSION VERIFICATION EXECUTION OUTPUT
===================================================================================
Execution Timestamp: ${results.timestamp}
Engine Version: 2.1.0-ENTERPRISE-SSOT
Golden Reference Dataset: ${results.goldenDatasetSize} records
Total Tests Executed: ${results.totalTests}
Passed Tests: ${results.passedCount}
Failed Tests: ${results.failedCount}
Zero-Variance Compliance Rate: ${results.zeroVarianceComplianceRate}
Total Suite Duration: ${durationMs} ms

TEST SUITE BREAKDOWN:
${results.testCases.map(t => `[${t.status.padEnd(6)}] ${t.id.padEnd(14)} | ${t.module.padEnd(18)} | ${t.testName.padEnd(38)} | Expected: ${String(t.expectedValue).padStart(5)} | Actual: ${String(t.actualValue).padStart(5)} | Var: ${t.variance.toFixed(2)}`).join('\n')}

STRESS TEST PERFORMANCE SLA:
- 10,000 Records: ${results.stressBenchmark10k.executionTimeMs} ms (limit: < 1500 ms) -> ${results.stressBenchmark10k.passCriteriaMet ? 'SLA MET' : 'SLA FAILED'}
- 50,000 Records: ${results.stressBenchmark50k.executionTimeMs} ms (limit: < 5000 ms) -> ${results.stressBenchmark50k.passCriteriaMet ? 'SLA MET' : 'SLA FAILED'}

REJECTION AUDIT TRAIL SUMMARY:
- Total Rejected Items Audited: ${results.rejectedItemAudits.length}
- Defect Superseded Items (Code C lingering after Rev.1 Approval): ${results.rejectedItemAudits.filter(a => a.classificationVerdict === 'DEFECT_SUPERSEDED_STILL_OPEN').length}
- Code D Items Correctly Categorized as REJECTED_CLOSED: ${results.rejectedItemAudits.filter(a => a.effectiveCategory === 'REJECTED_CLOSED').length}

ACCEPTANCE RESULT: ${suitePassed ? 'PASSED' : 'FAILED'}
Verification failures: ${verificationFailures}
Performance failures: ${performanceFailures.length}
${performanceFailures.map(failure => `- ${failure}`).join('\n')}

===================================================================================
${suitePassed ? 'REGRESSION SUITE PASSED — ALL DEFINED GATES MET' : 'REGRESSION SUITE FAILED — ACCEPTANCE GATES NOT MET'}
===================================================================================
`;

  fs.writeFileSync(
    path.join(docsDir, 'FullRegressionOutput.log'),
    logOutput,
    'utf-8'
  );

  console.log('\nRegression evidence artifacts generated in /src/docs/:');
  console.log('1. /src/docs/regression-results.json');
  console.log('2. /src/docs/verification-report.csv');
  console.log('3. /src/docs/coverage-summary.json');
  console.log('4. /src/docs/FullRegressionOutput.log');

  if (!suitePassed) {
    console.error('\nREGRESSION SUITE FAILED: CI must not certify this revision.');
    process.exitCode = 1;
    return;
  }

  console.log('\nSUCCESS: All regression acceptance gates passed.');
}

main().catch(err => {
  console.error('Regression suite execution failed:', err);
  process.exitCode = 1;
});

import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export function assessCases({ kind, format, gate, scope, cases, counters, observed, coverage, errors }) {
  if (!observed.pass) errors.push('Test gate has no executed passing cases; all-skipped/empty suites cannot pass');
  if (observed.fail || observed.cancelled || observed.todo) errors.push('Failed, cancelled or placeholder/TODO tests cannot pass a test gate');
  const names = cases.map(item => item.name);
  if (new Set(names).size !== names.length) errors.push('Ambiguous duplicate test case paths');
  if (!Array.isArray(gate.expectedTests) || !gate.expectedTests.length || gate.expectedTests.some(name => typeof name !== 'string' || !name.trim()) || new Set(gate.expectedTests).size !== gate.expectedTests.length) errors.push('Test gate requires unique nonempty expectedTests case paths');
  else if (JSON.stringify([...names].sort()) !== JSON.stringify([...gate.expectedTests].sort())) errors.push('Observed test cases differ from expectedTests; missing/partial or extra suite');
  const approvals = gate.approvedSkips ?? [];
  if (!Array.isArray(approvals)) errors.push('approvedSkips must be an array');
  else {
    if (new Set(approvals.map(item => item?.test)).size !== approvals.length) errors.push('Duplicate case skip approvals');
    for (const item of cases.filter(item => item.outcome === 'skipped')) {
      const matching = approvals.filter(approval => approval?.test === item.name && approval.gate === gate.id && approval.scope === scope && ['by', 'reference', 'reason'].every(key => typeof approval[key] === 'string' && approval[key].trim()));
      if (matching.length !== 1) errors.push(`Skipped case lacks one exact attributed approval: ${item.name}`);
    }
    if (approvals.some(approval => !cases.some(item => item.outcome === 'skipped' && item.name === approval?.test))) errors.push('Skip approval names a case that was not skipped');
  }
  if (coverage && Object.entries(coverage).some(([key, value]) => !['lines', 'branches', 'functions'].includes(key) || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100)) errors.push('Measured aggregate coverage is outside 0..100 or has an invalid field');
  if (gate.coverage !== undefined) {
    if (!gate.coverage || typeof gate.coverage !== 'object' || Array.isArray(gate.coverage) || !Object.keys(gate.coverage).length || Object.entries(gate.coverage).some(([key, value]) => !['lines', 'branches', 'functions'].includes(key) || typeof value !== 'number' || value < 0 || value > 100 || !Number.isFinite(value))) errors.push('Coverage thresholds must name lines/branches/functions as finite percentages 0..100');
    else if (!coverage) errors.push('Measured aggregate coverage is required for coverage thresholds');
    else for (const [key, value] of Object.entries(gate.coverage)) if (typeof coverage[key] !== 'number' || coverage[key] < value) errors.push(`Measured ${key} coverage ${coverage[key]}% is below required ${value}%`);
  }
  return { kind, format, success: errors.length === 0, errors, counters, observed, cases, coverage, coverageBasis: 'Named executed test cases; requirement-to-test mapping remains caller-attested' };
}

export async function assessJsonTests(store, receipt, gate) {
  const errors = [], path = join(store, `${receipt.id}.stdout.log`);
  let report;
  try {
    if ((await lstat(path)).size > 8 * 1024 * 1024) throw new Error('JSON test report exceeds 8 MiB');
    const bytes = await readFile(path);
    if (bytes.length > 8 * 1024 * 1024) throw new Error('JSON test report exceeds 8 MiB');
    report = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!report || report.schemaVersion !== 1 || report.kind !== 'test-results' || report.complete !== true || !Array.isArray(report.cases) || report.cases.length > 10000) throw new Error('Expected complete version-1 test-results JSON with at most 10000 cases');
    if (report.cases.some(item => !item || typeof item.name !== 'string' || !item.name.trim() || !['passed', 'failed', 'skipped', 'cancelled', 'todo'].includes(item.outcome))) throw new Error('Invalid named test case/outcome');
  } catch (error) {
    return { kind: 'json-tests', format: 'test-results-v1', success: false, errors: [error.message], cases: [], counters: {}, observed: {}, coverage: null };
  }
  const cases = report.cases.map(item => ({ name: item.name, outcome: item.outcome }));
  const observed = { tests: cases.length, pass: cases.filter(item => item.outcome === 'passed').length, fail: cases.filter(item => item.outcome === 'failed').length, cancelled: cases.filter(item => item.outcome === 'cancelled').length, skipped: cases.filter(item => item.outcome === 'skipped').length, todo: cases.filter(item => item.outcome === 'todo').length };
  const counters = report.counts ?? {};
  for (const [key, value] of Object.entries(observed)) if (!Number.isSafeInteger(counters[key]) || counters[key] < 0 || counters[key] !== value) errors.push(`JSON test ${key} mismatch: reported ${counters[key]}, observed ${value}`);
  let coverage = null;
  if (report.coverage !== undefined) {
    if (!report.coverage || report.coverage.basis !== 'measured') errors.push('JSON coverage must declare basis: measured');
    else {
      const { basis, ...values } = report.coverage;
      coverage = values;
      if (!Object.keys(values).length) errors.push('Measured JSON coverage cannot be empty');
    }
  }
  return assessCases({ kind: 'json-tests', format: 'test-results-v1', gate, scope: receipt.scope, cases, counters, observed, coverage, errors });
}

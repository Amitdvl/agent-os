import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { assessCases } from './test-results.mjs';

// Strict adapter for Node's TAP reporter, not a general TAP implementation.
// Counter reconciliation and exact expected case paths reject partial/all-skip
// suites; the caller still owns whether test assertions prove the requirement.
export async function assessNodeTests(store, receipt, gate) {
  const errors = [], cases = [], counters = {}, headings = new Map();
  let latest = null, tapHeaders = 0, lineNumber = 0, coverage = null, coverageRows = 0;
  for await (const line of createInterface({ input: createReadStream(join(store, `${receipt.id}.stdout.log`)), crlfDelay: Infinity })) {
    lineNumber++;
    if (line === 'TAP version 13') tapHeaders++;
    const heading = /^( *)# Subtest: (.*)$/.exec(line);
    if (heading) {
      const indent = heading[1].length;
      for (const key of headings.keys()) if (key >= indent) headings.delete(key);
      headings.set(indent, heading[2]);
    }
    const result = /^( *)(not ok|ok) (\d+)(?: - (.*?))?(?: # (SKIP|TODO)(?: (.*))?)?$/.exec(line);
    if (result) {
      const indent = result[1].length;
      const parents = [...headings].filter(([key]) => key < indent).sort((a, b) => a[0] - b[0]).map(([, value]) => value);
      latest = { name: [...parents, result[4] ?? ''].join(' > '), outcome: result[5] === 'SKIP' ? 'skipped' : result[5] === 'TODO' ? 'todo' : result[2] === 'ok' ? 'passed' : 'failed', type: 'test', line: lineNumber };
      cases.push(latest);
      if (cases.length > 10000) { errors.push('Node TAP case count exceeds 10000'); break; }
    }
    if (latest && /^\s+type: ['"]suite['"]\s*$/.test(line)) latest.type = 'suite';
    if (latest && /^\s+failureType: ['"]cancelledByParent['"]\s*$/.test(line)) latest.outcome = 'cancelled';
    const summary = /^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);
    if (summary) {
      if (summary[1] in counters) errors.push(`Duplicate Node TAP ${summary[1]} counter`);
      counters[summary[1]] = Number(summary[2]);
    }
    const measured = /^# all files\s*\|\s*(-?\d+(?:\.\d+)?)\s*\|\s*(-?\d+(?:\.\d+)?)\s*\|\s*(-?\d+(?:\.\d+)?)\s*\|/.exec(line);
    if (/^# all files\s*\|/.test(line)) { coverageRows++; if (!measured) errors.push('Malformed aggregate Node coverage row'); }
    if (measured) {
      coverage = { lines: Number(measured[1]), branches: Number(measured[2]), functions: Number(measured[3]) };
      if (Object.values(coverage).some(value => !Number.isFinite(value) || value < 0 || value > 100)) errors.push('Measured aggregate Node coverage is outside 0..100');
    }
  }
  if (tapHeaders !== 1) errors.push('Exactly one Node TAP version 13 header is required');
  if (coverageRows > 1) errors.push('Duplicate aggregate coverage row');
  for (const key of ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) if (!(key in counters)) errors.push(`Missing Node TAP ${key} counter`);
  const tests = cases.filter(item => item.type === 'test');
  const observed = { tests: tests.length, suites: cases.length - tests.length, pass: tests.filter(item => item.outcome === 'passed').length, fail: tests.filter(item => item.outcome === 'failed').length, cancelled: tests.filter(item => item.outcome === 'cancelled').length, skipped: tests.filter(item => item.outcome === 'skipped').length, todo: tests.filter(item => item.outcome === 'todo').length };
  for (const [key, value] of Object.entries(observed)) if (counters[key] !== value) errors.push(`Node TAP ${key} mismatch: summary ${counters[key]}, observed ${value}`);
  return assessCases({ kind: 'node-tests', format: 'node-tap', gate, scope: receipt.scope, cases: tests, counters, observed, coverage, errors });
}

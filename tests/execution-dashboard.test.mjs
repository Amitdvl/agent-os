import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { dashboard } from '../bootstrap/execution/dashboard.mjs';

function sample() {
  return {
    id: 'job', root: '/workspace', session: 'S1', version: 2, updated: '2026-01-01',
    state: {
      owner: 'Alex', request: 'Build report', tier: 'supervised', history: ['private history'],
      requirements: [{ id: 'R', outcome: 'Report ready' }],
      tasks: [
        { id: 'T1', title: 'Collect data', owner: 'Ali', status: 'verified', deps: [], requires: ['R'],
          evidence: { summary: 'Source verified', files: [{ path: 'private path' }] } },
        { id: 'T2', title: 'Format', owner: 'Sam', status: 'waiting', deps: ['T1'], requires: ['R'],
          hold: { kind: 'dependency', reason: 'Template missing', owner: 'Lou', next: 'Locate template' } },
      ],
    },
    result: { status: 'waiting', ready: [], next: 'Locate template', complete: false },
  };
}

test('dashboard restricts active content and preserves hostile text only as JSON data', () => {
  const row = sample();
  row.state.request = '</script><img src="https://invalid" onerror="alert(1)"><script>';
  const html = dashboard([row]);
  assert.doesNotMatch(html, /<img|innerHTML|private history|private path|<script src=/);
  assert.match(html, /default-src 'none'/);
  const [, script] = html.match(/<script>([^]*?)<\/script>/);
  const hash = createHash('sha256').update(script).digest('base64');
  assert.ok(html.includes("script-src 'sha256-" + hash + "'"));
  const [record] = JSON.parse(html.match(/type="application\/json">([^]*?)<\/script>/)[1]);
  assert.equal(record.request, row.state.request);
  assert.equal(record.tasks[0].evidence, 'Source verified');
  assert.equal(record.tasks[1].blocker, 'dependency · Template missing · Lou · Locate template');
  assert.deepEqual(record.tasks[1].deps, ['T1']);
});

test('dashboard supports empty and cross-project snapshots without changing inputs', () => {
  assert.match(dashboard([]), /type="application\/json">\[\]/);
  const rows = [sample(), { ...sample(), root: '/another' }];
  const original = structuredClone(rows);
  const html = dashboard(rows);
  assert.match(html, /\/workspace/);
  assert.match(html, /\/another/);
  assert.deepEqual(rows, original);
});

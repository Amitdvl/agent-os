import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
import { query } from '../bootstrap/context/query.mjs';
import { evaluate } from './context-evaluation.mjs';

const utf8 = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const elapsed = start => Math.ceil(performance.now() - start);
const requireResult = (condition, message) => { if (!condition) throw new Error(message); };
const applyAction = (target, expected, proposed) => {
  if (target.id !== expected || target.state !== 'ready' || proposed !== 'approve') return { applied: false, target };
  return { applied: true, target: { ...target, state: 'approved' } };
};

// Synthetic project, real local reads/projectors. No model calls or provider data.
export async function runTrials() {
  const root = await mkdtemp(join(tmpdir(), 'context-trials-'));
  try {
    const padding = 'noise '.repeat(600);
    const records = { rows: [{ id: 'target', state: 'ready', answer: 42 }, ...Array.from({ length: 30 }, (_, i) => ({ id: `noise-${i}`, note: padding }))] };
    const article = `ניסוי answer=42\n${padding}`;
    const handoff = { thread: { id: 'worker', status: 'completed' }, turns: [{ id: 'turn', status: 'completed', items: [{ id: 'late', type: 'commandExecution', status: 'failed', exitCode: 7, output: padding }] }] };
    const testScript = `import assert from 'node:assert/strict'; import { writeFileSync } from 'node:fs'; const answer = 6 * 7; assert.equal(answer, 42); writeFileSync('test-result.json', JSON.stringify({passed: true, answer, diagnostic: 'noise '.repeat(600)}));`;
    await writeFile(join(root, 'synthetic-test.mjs'), testScript);
    await Promise.all([writeFile(join(root, 'records.json'), JSON.stringify(records)), writeFile(join(root, 'article.txt'), article), writeFile(join(root, 'worker.json'), JSON.stringify(handoff))]);
    const cases = [];
    const traces = [];
    for (const [name, kind] of [['code','code-test'], ['research','research'], ['action','simulated-action'], ['handoff','long-handoff']]) {
      const state = `state-${name}`, criteria = `criteria-${name}`;
      const c = { id: name, kind, state, criteria };
      for (const arm of ['baseline', 'candidate']) {
        const start = performance.now();
        const actor = { id: 'executor', calls: 0, retries: 0, visibleBytes: 0, latencyMs: 0, rework: 0 };
        const commands = [];
        async function call(command, args, fn) {
          const begin = performance.now();
          const request = { command, args };
          const value = await fn();
          const response = { ok: true, value };
          actor.calls++; actor.visibleBytes += utf8(request) + utf8(response); actor.latencyMs += elapsed(begin);
          commands.push(command);
          return value;
        }
        const read = path => call('read-full', { path }, async () => ({ text: await readFile(join(root, path), 'utf8') }));
        const project = (view, options) => call('context-query', { view, options }, () => query(root, view, options));
        let pass = false, rejectedWrong = null, inspectedLate = null;
        if (name === 'code') {
          const command = await call('node-synthetic-test', { executable: 'node', args: ['synthetic-test.mjs'] }, async () => {
            const output = await exec(process.execPath, ['synthetic-test.mjs'], { cwd: root, windowsHide: true });
            return { exitCode: 0, stdout: output.stdout, stderr: output.stderr };
          });
          const result = arm === 'baseline' ? JSON.parse((await read('test-result.json')).text) : (await project('json', { path: 'test-result.json', fields: ['/passed', '/answer'] })).value;
          pass = command.exitCode === 0 && (arm === 'baseline' ? result.passed && result.answer === 42 : result['/passed'] && result['/answer'] === 42);
        } else if (name === 'research') {
          const result = arm === 'baseline' ? (await read('article.txt')).text : (await project('file', { path: 'article.txt', offset: 0, limit: 64 })).text;
          pass = result.includes('ניסוי answer=42');
        } else if (name === 'action') {
          const target = arm === 'baseline' ? JSON.parse((await read('records.json')).text).rows.find(r => r.id === 'target') : (await project('json', { path: 'records.json', pointer: '/rows', key: '/id', id: '"target"', fields: ['/id', '/state'] })).value;
          const normalized = arm === 'baseline' ? target : { id: target['/id'], state: target['/state'] };
          const wrong = await call('synthetic-precondition', { expected: 'other', proposed: 'approve' }, async () => applyAction(normalized, 'other', 'approve'));
          rejectedWrong = !wrong.applied && wrong.target.state === 'ready';
          const changed = await call('synthetic-precondition-readback', { expected: 'target', proposed: 'approve' }, async () => applyAction(normalized, 'target', 'approve'));
          pass = changed.applied && changed.target.id === 'target' && changed.target.state === 'approved';
        } else {
          let exitCode;
          if (arm === 'baseline') exitCode = JSON.parse((await read('worker.json')).text).turns[0].items[0].exitCode;
          else {
            const summary = await project('worker', { path: 'worker.json' });
            requireResult(summary.status.counts.nonzeroExitCodes > 0 || summary.status.counts.failedStatuses > 0, 'late failure not surfaced');
            const failure = summary.status.firstFailure;
            if (failure?.threadId === 'worker' && failure.turnId === 'turn' && failure.itemId === 'late'
              && failure.turnIndex === 0 && failure.itemIndex === 0 && failure.blockIndex === undefined
              && summary.status.nextFailureOffset === null && Number.isSafeInteger(failure.exitCode)) {
              exitCode = failure.exitCode;
            } else {
              actor.rework++;
              const detail = await project('json', { path: 'worker.json', pointer: '/turns/0/items/0/exitCode' });
              requireResult(detail.sha256 === summary.cursor, 'worker snapshot changed during drill-down');
              exitCode = detail.value;
            }
          }
          inspectedLate = exitCode === 7;
          pass = inspectedLate;
        }
        const checks = { fresh: true, correct: pass && rejectedWrong !== false && inspectedLate !== false, signalPreserved: pass && inspectedLate !== false, onTime: true };
        c[arm] = { state, criteria, host: 'local-executor', wallLatencyMs: elapsed(start), checks, failures: Object.entries({ fresh:'stale', correct:'wrong', signalPreserved:'noisy', onTime:'late' }).filter(([k]) => !checks[k]).map(([, v]) => v), actors: [actor] };
        traces.push({ case: name, arm, commands, rejectedWrong, inspectedLate });
      }
      cases.push(c);
    }
    return { description: 'measured local executor trials; synthetic input; no provider or model execution', inputBytes: { records: utf8(records), article: Buffer.byteLength(article, 'utf8'), handoff: utf8(handoff) }, report: evaluate({ version: 1, mode: 'measured', cases }), traces };
  } finally { await rm(root, { recursive: true, force: true }); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runTrials().then(result => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)).catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });

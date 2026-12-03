import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { constants } from 'node:os';
import { durableJson, emit, fail, identity, integer, newRecord, parse, saveRecord, snapshot, storePath } from './common.mjs';

function diagnosticCollector() {
  const decoder = new StringDecoder('utf8');
  let pending = '', first = null, primary = null, primaryLine = null, rank = 0, count = 0;
  function line(text) {
    count++;
    text = text.trim();
    if (!text) return;
    first ??= text.slice(0, 500);
    const candidateRank = /^(?:not ok\b|FAIL(?:ED)?\b|✖|×)|\b(?:test|suite)\b.*\bfailed\b/i.test(text) ? 4 : /\b(?:AssertionError|ERR_ASSERTION|fatal)\b/i.test(text) ? 3 : /\b(?:error|exception|fail(?:ed|ure)?)\b/i.test(text) ? 2 : 0;
    if (candidateRank > rank && !/^\s*(?:\[[^\]]*\]\s*)?warn(?:ing)?\b/i.test(text)) { primary = text.slice(0, 500); primaryLine = count; rank = candidateRank; }
  }
  function append(text) {
    const pieces = text.split('\n');
    for (let i = 0; i < pieces.length; i++) {
      pending = (pending + pieces[i]).slice(0, 8192);
      if (i < pieces.length - 1) { line(pending); pending = ''; }
    }
  }
  return {
    add(buffer) {
      // Raw evidence is never clipped. The projection preserves physical line
      // numbers while retaining at most 8192 characters from each line.
      append(decoder.write(buffer));
    },
    finish() { append(decoder.end()); if (pending) line(pending); return { primary, primaryLine, rank, first, lines: count }; },
  };
}

export async function capture(argv) {
  const opts = parse(argv, ['store', 'cwd', 'input', 'scope', 'timeout-ms', 'json'], ['input']);
  if (!opts.rest.length) fail('capture requires -- <executable> [arguments]');
  const cwd = await realpath(resolve(opts.cwd ?? process.cwd()));
  const timeoutMs = integer(opts['timeout-ms'], 0, 1, 86400000, '--timeout-ms');
  const inputs = (opts.input ?? []).map(path => resolve(cwd, path));
  if (!inputs.length) fail('capture requires at least one --input defining the relevant dependency scope');
  const store = await storePath(opts.store);
  const receipt = newRecord('capture', opts.scope ?? 'command');
  receipt.status = 'running';
  receipt.identity = await identity(cwd, opts.rest, inputs);
  receipt.dependencies = receipt.identity.inputs;
  receipt.startedAt = new Date().toISOString();
  await durableJson(join(store, `${receipt.id}.start.json`), receipt);
  const handles = {}, digests = {}, diagnostics = {}, lengths = {};
  try {
    for (const name of ['stdout', 'stderr']) {
      handles[name] = await open(join(store, `${receipt.id}.${name}.log`), 'wx', 0o600);
      digests[name] = createHash('sha256'); diagnostics[name] = diagnosticCollector(); lengths[name] = 0;
    }
    const started = performance.now();
    let spawnError = null, timedOut = false;
    const streamErrors = [];
    const child = spawn(receipt.identity.executable.available ? receipt.identity.executable.resolved : opts.rest[0], opts.rest.slice(1), { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const finished = new Promise(resolveResult => {
      child.once('error', error => { spawnError = { code: error.code ?? 'SPAWN_ERROR', message: error.message }; });
      child.once('close', (exitCode, signal) => resolveResult({ exitCode, signal }));
    });
    const forward = signal => child.kill(signal);
    const onInterrupt = () => forward('SIGINT');
    const onTerminate = () => forward('SIGTERM');
    process.on('SIGINT', onInterrupt); process.on('SIGTERM', onTerminate);
    const timer = timeoutMs ? setTimeout(() => {
      timedOut = true; child.kill('SIGKILL');
      // Descendants may retain inherited pipes. Stop waiting for those pipes;
      // this is deliberately not a process-tree containment mechanism.
      child.stdout.destroy(); child.stderr.destroy();
    }, timeoutMs) : null;
    let result;
    try {
      const pipes = ['stdout', 'stderr'].map(async name => {
        try {
          for await (const buffer of child[name]) {
            await handles[name].writeFile(buffer);
            digests[name].update(buffer); lengths[name] += buffer.length; diagnostics[name].add(buffer);
          }
        } catch (error) {
          streamErrors.push({ stream: name, code: error.code ?? 'STREAM_ERROR', message: error.message });
          if (!timedOut) { child.kill('SIGKILL'); throw error; }
        }
      });
      const all = await Promise.all([finished, ...pipes]);
      result = all[0];
    } finally {
      if (timer) clearTimeout(timer);
      process.removeListener('SIGINT', onInterrupt); process.removeListener('SIGTERM', onTerminate);
    }
    for (const handle of Object.values(handles)) await handle.sync();
    receipt.status = 'finished';
    receipt.finishedAt = new Date().toISOString(); receipt.durationMs = Math.round(performance.now() - started);
    receipt.result = { ...result, spawnError, timedOut, processId: child.pid ?? null, streamErrors, containment: 'direct-child-only; use the owning job manager for descendant lifecycle' };
    receipt.logs = Object.fromEntries(['stdout', 'stderr'].map(name => [name, { path: join(store, `${receipt.id}.${name}.log`), sha256: digests[name].digest('hex'), bytes: lengths[name], ...diagnostics[name].finish() }]));
    try { receipt.endDependencies = await snapshot(inputs); receipt.inputsStable = receipt.dependencies.digest === receipt.endDependencies.digest; }
    catch (error) { receipt.endDependenciesError = error.message; receipt.inputsStable = false; }
    receipt.success = result.exitCode === 0 && !result.signal && !spawnError && !timedOut;
    const ranked = Object.entries(receipt.logs).sort((a, b) => b[1].rank - a[1].rank);
    receipt.primaryFailure = receipt.success ? null : spawnError?.message ?? ranked.find(([, value]) => value.primary)?.[1].primary ?? (timedOut ? 'Process timed out' : result.signal ? `Process terminated by ${result.signal}` : `Process exited ${result.exitCode}`);
    receipt.failureDiagnostics = receipt.success ? [] : ranked.filter(([, value]) => value.primary).map(([stream, value]) => ({ stream, message: value.primary, rank: value.rank }));
    const primary = ranked.find(([, value]) => value.primary);
    receipt.primaryFailureLocation = !receipt.success && primary ? { stream: primary[0], line: primary[1].primaryLine } : null;
    await saveRecord(store, receipt);
    const exit = spawnError ? 127 : result.signal ? 128 + (constants.signals[result.signal] ?? 1) : result.exitCode ?? 1;
    emit({ id: receipt.id, kind: receipt.kind, success: receipt.success, result: receipt.result, inputsStable: receipt.inputsStable, primaryFailure: receipt.primaryFailure, primaryFailureLocation: receipt.primaryFailureLocation, failureDiagnostics: receipt.failureDiagnostics, evidence: join(store, `${receipt.id}.json`), logs: Object.fromEntries(Object.entries(receipt.logs).map(([key, value]) => [key, { path: value.path, bytes: value.bytes, sha256: value.sha256 }])) });
    return exit;
  } finally {
    for (const handle of Object.values(handles)) await handle.close().catch(() => {});
  }
}

import { createReadStream } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { canonical, emit, fail, freshness, hash, integer, loadRecord, newRecord, parse, readJson, required, saveRecord, snapshot, storePath, verifyCapture, within } from './common.mjs';
import { assessNodeTests } from './node-tap.mjs';
import { assessJsonTests } from './test-results.mjs';

const baseArgs = ['store', 'json'];
function uniqueIds(values, label) {
  if (!Array.isArray(values) || values.length === 0) fail(`${label} must be a nonempty array`);
  const ids = values.map(item => required(typeof item === 'string' ? item : item.id, `${label} id`));
  if (new Set(ids).size !== ids.length) fail(`${label} has duplicate IDs`);
  return ids;
}

function projection(record, state) {
  return { id: record.id, kind: record.kind, scope: record.scope, success: record.success, ...(state ? { ...state } : {}), ...(record.counts ? { counts: record.counts } : {}), ...(record.primaryFailure ? { primaryFailure: record.primaryFailure } : {}) };
}

function gateProjection(gate, caseName) {
  if (!gate.assessment) return gate;
  const { cases, errors, ...assessment } = gate.assessment;
  const selected = cases ? caseName ? cases.filter(item => item.name === caseName) : [...cases.filter(item => item.outcome !== 'passed'), ...cases.filter(item => item.outcome === 'passed')].slice(0, 3) : [];
  return { ...gate, assessment: { ...assessment, ...(cases ? { cases: selected, casesTotal: cases.length, casesOmitted: cases.length - selected.length } : {}), ...(errors ? { errors: errors.slice(0, 3), errorsOmitted: Math.max(0, errors.length - 3) } : {}) } };
}

const failureFirst = items => [...items.filter(item => item.state === 'failed' || item.state === 'missing' || item.pass === false), ...items.filter(item => !(item.state === 'failed' || item.state === 'missing' || item.pass === false))];

export async function usable(store, record, ancestors = new Set()) {
  if (ancestors.has(record.id) || ancestors.size > 20) fail('Receipt dependency cycle/depth limit');
  const lineage = new Set([...ancestors, record.id]);
  if (record.kind === 'capture') await verifyCapture(store, record);
  let state = await freshness(record);
  if (!record.success || record.inputsStable === false) state = { ...state, state: 'historical', reason: !record.success ? 'Receipt records a failure; failure evidence is historical, never a passing gate' : 'Inputs changed during execution' };
  if (state.state === 'reusable') {
    const references = record.kind === 'acceptance' ? record.gates.filter(gate => gate.state === 'passed').map(gate => gate.receipt) : record.kind === 'preflight' ? record.checks.filter(check => check.type === 'receipt').map(check => check.receipt) : record.kind === 'reconcile' ? [record.receipt] : [];
    for (const id of references) {
      const child = await loadRecord(store, id), childState = await usable(store, child, lineage);
      if (childState.state !== 'reusable') return { state: childState.state, reason: `Referenced receipt ${id}: ${childState.reason}` };
    }
  }
  return state;
}

export async function accept(argv) {
  const opts = parse(argv, [...baseArgs, 'manifest']);
  const store = await storePath(opts.store), manifestPath = resolve(required(opts.manifest, '--manifest'));
  const manifest = await readJson(manifestPath), cwd = await realpath(resolve(manifest.cwd ?? dirname(manifestPath)));
  const ids = uniqueIds(manifest.gates, 'gates');
  const requiredCoverage = uniqueIds(manifest.coverage?.required, 'coverage.required');
  if (!Array.isArray(manifest.coverage.covered)) fail('coverage.covered must be an array');
  const dependencies = [manifestPath, ...(manifest.dependencies ?? []).map(path => resolve(cwd, required(path, 'dependency')))];
  const gates = [];
  for (const gate of manifest.gates) {
    if (!gate || typeof gate !== 'object') fail('Each gate must be an object');
    if (gate.required !== undefined && typeof gate.required !== 'boolean') fail('gate.required must be boolean');
    if (gate.status === 'skip') {
      const approval = gate.approval;
      const approved = Boolean(approval && ['by', 'reference', 'reason'].every(key => typeof approval[key] === 'string' && approval[key].trim()) && approval.gate === gate.id && approval.scope === manifest.scope);
      gates.push({ id: gate.id, required: gate.required !== false, state: approved ? 'approved-skip' : 'failed', reason: approved ? approval.reason : 'Skip lacks exact gate/scope approval and reason', ...(approved ? { approval } : {}) });
    } else {
      let state;
      try {
        const receipt = await loadRecord(store, required(gate.receipt, 'gate.receipt'));
        if (receipt.kind !== 'capture') fail('Acceptance gates require executed capture receipts');
        if (receipt.scope !== manifest.scope) fail('Capture scope does not match acceptance scope');
        if (!['process', 'node-tests', 'json-tests'].includes(gate.kind)) fail('Gate must explicitly declare kind: process, node-tests or json-tests');
        if (gate.kind === 'process' && (gate.coverage !== undefined || gate.expectedTests !== undefined || gate.approvedSkips !== undefined)) fail('Process-only gates cannot claim measured test coverage/cases; use a typed test adapter');
        if (!gate.expected || !Array.isArray(gate.expected.argv) || !Array.isArray(gate.expected.inputs) || !gate.expected.argv.length || !gate.expected.inputs.length) fail('Gate requires expected.argv and expected.inputs to bind the intended invocation');
        const expectedInputs = [...new Set(gate.expected.inputs.map(path => resolve(cwd, required(path, 'expected input'))))].sort();
        if (await realpath(resolve(cwd, required(gate.expected.cwd, 'expected.cwd'))) !== receipt.identity.cwd) fail('Capture cwd does not match expected gate cwd');
        if (JSON.stringify(gate.expected.argv) !== JSON.stringify(receipt.identity.argv) || JSON.stringify(expectedInputs) !== JSON.stringify(receipt.dependencies.roots)) fail('Capture command/input scope does not match the expected gate invocation');
        state = await usable(store, receipt);
        dependencies.push(...receipt.dependencies.roots, join(store, `${receipt.id}.json`), ...['stdout', 'stderr'].map(stream => join(store, `${receipt.id}.${stream}.log`)));
        let assessment;
        if (gate.kind === 'node-tests') assessment = await assessNodeTests(store, receipt, gate);
        else if (gate.kind === 'json-tests') assessment = await assessJsonTests(store, receipt, gate);
        else assessment = { kind: 'process', success: state.state === 'reusable', coverageBasis: 'Process exit only; requirement mapping is caller-attested and does not establish executed tests or measured coverage' };
        const passed = state.state === 'reusable' && assessment.success;
        gates.push({ id: gate.id, required: gate.required !== false, receipt: receipt.id, state: passed ? 'passed' : 'failed', reason: receipt.primaryFailure ?? assessment.errors?.[0] ?? state.reason, assessment });
      } catch (error) { gates.push({ id: gate.id, required: gate.required !== false, state: 'failed', reason: error.message }); }
    }
  }
  const coverage = requiredCoverage.map(id => {
    const links = manifest.coverage.covered.filter(item => item?.id === id);
    const valid = links.some(item => gates.some(gate => gate.id === item.gate && gate.state === 'passed' && (gate.assessment.kind === 'process' || gate.assessment.cases.some(test => test.name === item.test && test.outcome === 'passed'))));
    return { id, state: valid ? 'covered' : 'missing', gates: links.map(item => item.gate), mappingBasis: 'Caller-attested requirement mapping; node-tests links must name an observed passing case' };
  });
  for (const link of manifest.coverage.covered) if (!requiredCoverage.includes(link.id) || !ids.includes(link.gate)) fail('Coverage link names an unknown requirement or gate');
  const failed = gates.filter(gate => gate.required && gate.state === 'failed');
  const missing = coverage.filter(item => item.state === 'missing');
  const receipt = newRecord('acceptance', manifest.scope);
  receipt.manifest = manifestPath; receipt.manifestSha256 = hash(await readFile(manifestPath));
  receipt.dependencies = await snapshot(dependencies); receipt.gates = gates; receipt.coverage = coverage;
  receipt.counts = { gates: gates.length, required: gates.filter(gate => gate.required).length, passed: gates.filter(gate => gate.state === 'passed').length, approvedSkips: gates.filter(gate => gate.state === 'approved-skip').length, failed: gates.filter(gate => gate.state === 'failed').length, requiredFailed: failed.length, coverageRequired: coverage.length, covered: coverage.length - missing.length };
  receipt.success = failed.length === 0 && missing.length === 0;
  receipt.primaryFailure = failed[0]?.reason ?? (missing.length ? `Missing coverage: ${missing[0].id}` : null);
  receipt.limit = 'Local evidence evaluation; approval attribution and completeness of declared gates/dependencies require independent review';
  await saveRecord(store, receipt);
  emit({ ...projection(receipt), gates: failureFirst(gates).slice(0, 5).map(gate => gateProjection(gate)), gatesOmitted: Math.max(0, gates.length - 5), missingCoverage: missing.slice(0, 5).map(item => item.id), missingCoverageOmitted: Math.max(0, missing.length - 5), coverageBasis: 'Requirement links are caller-attested; node-tests require measured passing named cases, while process gates establish process exit only', evidence: join(store, `${receipt.id}.json`) });
  return receipt.success ? 0 : 1;
}

export async function inspect(argv) {
  const opts = parse(argv, [...baseArgs, 'id', 'stream', 'lines', 'from-line', 'gate', 'case']);
  const store = await storePath(opts.store), receipt = await loadRecord(store, opts.id);
  const state = await usable(store, receipt);
  let detail;
  if (opts.case && !opts.gate) fail('--case requires an exact --gate');
  if (opts.gate && (receipt.kind !== 'acceptance' || opts.stream)) fail('--gate requires an acceptance receipt and cannot combine with --stream');
  if (opts.stream) {
    if (receipt.kind !== 'capture' || !['stdout', 'stderr', 'primary'].includes(opts.stream)) fail('--stream requires a capture and stdout, stderr or primary');
    const stream = opts.stream === 'primary' ? receipt.primaryFailureLocation?.stream ?? 'stderr' : opts.stream;
    const limit = integer(opts.lines, 20, 1, 200, '--lines');
    const fromLine = integer(opts['from-line'], receipt.primaryFailureLocation?.stream === stream ? Math.max(1, receipt.primaryFailureLocation.line - 3) : 1, 1, 1000000000, '--from-line');
    const decoder = new TextDecoder();
    let content = '', lines = 0, sourceLine = 1, truncated = false;
    for await (const chunk of createReadStream(join(store, `${receipt.id}.${stream}.log`))) {
      const decoded = decoder.decode(chunk, { stream: true });
      for (const char of decoded) {
        if (sourceLine < fromLine) { if (char === '\n') sourceLine++; continue; }
        if (lines >= limit || content.length >= 16000) { truncated = true; break; }
        content += char; if (char === '\n') lines++;
      }
      if (truncated) break;
    }
    detail = { stream, fromLine, content, truncated, maxLines: limit, maxCharacters: 16000, primaryFailureLocation: receipt.primaryFailureLocation };
  } else if (opts.gate) {
    const gate = receipt.gates.find(item => item.id === opts.gate);
    if (!gate) fail('No gate with that exact ID');
    if (opts.case && !gate.assessment?.cases?.some(item => item.name === opts.case)) fail('No case with that exact name in the selected gate');
    detail = { gates: [gateProjection(gate, opts.case)], gatesOmitted: receipt.gates.length - 1 };
  } else detail = { result: receipt.result, primaryFailureLocation: receipt.primaryFailureLocation, gates: receipt.gates ? failureFirst(receipt.gates).slice(0, 5).map(gate => gateProjection(gate)) : undefined, gatesOmitted: Math.max(0, (receipt.gates?.length ?? 0) - 5), coverage: receipt.coverage ? failureFirst(receipt.coverage).slice(0, 5) : undefined, coverageOmitted: Math.max(0, (receipt.coverage?.length ?? 0) - 5), checks: receipt.checks ? failureFirst(receipt.checks).slice(0, 5) : undefined, checksOmitted: Math.max(0, (receipt.checks?.length ?? 0) - 5), search: receipt.search, action: receipt.action };
  emit({ ...projection(receipt, state), detail, evidence: join(store, `${receipt.id}.json`) });
  return 0;
}

export async function reuse(argv, reconcile = false) {
  const opts = parse(argv, [...baseArgs, 'id']);
  const store = await storePath(opts.store);
  if (!/^[a-z]+-[0-9a-f-]{36}$/.test(required(opts.id, '--id'))) fail('Invalid receipt ID');
  let receipt, state;
  try { receipt = await loadRecord(store, opts.id); state = await usable(store, receipt); }
  catch (error) {
    state = { state: 'needs-reconciliation', reason: `Evidence is unavailable or cannot be verified: ${error.message}` };
    receipt = { id: opts.id, kind: 'unresolved', scope: 'unresolved-evidence', success: false };
  }
  if (reconcile) {
    const note = newRecord('reconcile', receipt.scope);
    note.receipt = receipt.id; note.dependencies = receipt.dependencies; note.assessment = state; note.success = state.state === 'reusable';
    await saveRecord(store, note);
    emit({ ...projection(receipt, state), reconciliation: note.id });
  } else emit(projection(receipt, state));
  return state.state === 'reusable' ? 0 : 1;
}

export async function search(argv) {
  const opts = parse(argv, [...baseArgs, 'cwd', 'path', 'query', 'max-files', 'max-bytes', 'max-matches', 'scope'], ['path']);
  const store = await storePath(opts.store), cwd = await realpath(resolve(opts.cwd ?? process.cwd()));
  const paths = (opts.path ?? []).map(path => resolve(cwd, path));
  const query = required(opts.query, '--query');
  if (/[\r\n\0]/.test(query)) fail('Literal line search query cannot contain newlines or NUL');
  const maxMatches = integer(opts['max-matches'], 20, 1, 200, '--max-matches');
  const bounds = { maxFiles: integer(opts['max-files'], 10000, 1, 100000, '--max-files'), maxBytes: integer(opts['max-bytes'], 64 * 1024 * 1024, 1, 1024 * 1024 * 1024, '--max-bytes'), collect: true };
  const { files, ...dependencies } = await snapshot(paths, bounds);
  if (dependencies.entries.some(entry => entry.type === 'missing')) fail('Search scopes must exist; a missing path is not a complete negative search');
  let count = 0;
  const matches = [];
  for (const file of files) {
    let decoded;
    try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer); }
    catch { fail(`Search scope is not valid UTF-8: ${file.path}`); }
    if (decoded.includes('\0')) fail(`Binary/NUL content is unsupported in a complete UTF-8 search: ${file.path}`);
    const lines = decoded.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes(query)) {
        count++;
        if (matches.length < maxMatches) matches.push({ path: file.path, line: i + 1, excerpt: lines[i].slice(0, 500) });
      }
    }
  }
  const receipt = newRecord('search', opts.scope ?? 'literal-search');
  receipt.dependencies = dependencies; receipt.success = true;
  receipt.search = { query, mode: 'literal-utf8-lines', paths: dependencies.roots, complete: true, negative: count === 0, matchingLines: count, projectedMatches: matches.length, matchesOmitted: count - matches.length, matches, bounds };
  await saveRecord(store, receipt);
  emit({ ...projection(receipt), search: receipt.search, evidence: join(store, `${receipt.id}.json`) });
  return 0;
}

export async function preflight(argv) {
  const opts = parse(argv, [...baseArgs, 'manifest']);
  const store = await storePath(opts.store), manifestPath = resolve(required(opts.manifest, '--manifest')), manifest = await readJson(manifestPath);
  uniqueIds(manifest.checks, 'checks');
  const scope = required(manifest.scope, 'scope'), cwd = await realpath(resolve(manifest.cwd ?? dirname(manifestPath)));
  const paths = [manifestPath], checks = [];
  for (const check of manifest.checks) {
    let pass = false, reason, condition;
    if (check.type === 'file') {
      const requestedPath = resolve(cwd, required(check.path, 'check.path'));
      // Resolve existing ancestor aliases even when the final file is absent.
      // Direct symlink dependencies remain unsupported, as in snapshot().
      try { if ((await lstat(requestedPath)).isSymbolicLink()) fail(`Symlink dependency is unsupported: ${requestedPath}`); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const path = await canonical(requestedPath);
      condition = { path, requestedPath, exists: check.exists, ...(check.sha256 ? { sha256: check.sha256 } : {}) };
      paths.push(path);
      if (typeof check.exists !== 'boolean') fail('File precondition requires boolean exists');
      const snap = await snapshot([path]);
      const entry = snap.entries[0];
      pass = check.exists ? entry.type === 'file' && (!check.sha256 || check.sha256 === entry.sha256) : entry.type === 'missing';
      reason = pass ? 'File precondition holds' : 'File existence/content precondition does not hold';
    } else if (check.type === 'receipt' || check.type === 'failure') {
      const receipt = await loadRecord(store, required(check.receipt, 'check.receipt'));
      condition = { receipt: receipt.id };
      if (receipt.scope !== scope) fail('Receipt/failure checks require the exact same scope; no global failure bans');
      paths.push(...(receipt.dependencies?.roots ?? []), join(store, `${receipt.id}.json`));
      if (check.type === 'failure') {
        if (receipt.success !== false) fail('Failure preconditions require a failed receipt');
        const fresh = await freshness(receipt);
        pass = fresh.state === 'historical';
        reason = pass ? 'Previous failure dependencies changed; rerun the failed operation before claiming resolution' : fresh.state === 'needs-reconciliation' ? `Failure prerequisites need reconciliation: ${fresh.reason}` : `Unchanged scoped failure: ${receipt.primaryFailure ?? receipt.id}`;
      } else {
        const fresh = await usable(store, receipt); pass = fresh.state === 'reusable'; reason = fresh.reason;
      }
    } else fail(`Unsupported preflight check: ${check.type}`);
    checks.push({ id: check.id, type: check.type, pass, reason, ...condition });
  }
  const receipt = newRecord('preflight', scope);
  receipt.dependencies = await snapshot(paths); receipt.checks = checks; receipt.success = checks.every(check => check.pass);
  receipt.primaryFailure = checks.find(check => !check.pass)?.reason ?? null;
  receipt.counts = { checks: checks.length, passed: checks.filter(check => check.pass).length, failed: checks.filter(check => !check.pass).length };
  await saveRecord(store, receipt);
  emit({ ...projection(receipt), checks: failureFirst(checks).slice(0, 5), checksOmitted: Math.max(0, checks.length - 5), evidence: join(store, `${receipt.id}.json`) });
  return receipt.success ? 0 : 1;
}

export async function action(argv) {
  const opts = parse(argv, [...baseArgs, 'manifest', 'execute']);
  const store = await storePath(opts.store), manifestPath = resolve(required(opts.manifest, '--manifest')), manifest = await readJson(manifestPath);
  const scope = required(manifest.scope, 'scope');
  if (manifest.operation !== 'create-file') fail('Only the bounded create-file sandbox action is supported');
  if (typeof manifest.content !== 'string') fail('action.content must be a string');
  const requestedTarget = resolve(required(manifest.target, 'action.target'));
  if (requestedTarget !== manifest.target) fail('action.target must be an exact absolute normalized path');
  const target = await canonical(requestedTarget);
  const expectedHash = hash(manifest.content), approval = manifest.approval;
  if (!approval || approval.target !== requestedTarget || approval.operation !== manifest.operation || approval.scope !== scope || approval.contentSha256 !== expectedHash || !approval.by?.trim() || !approval.reference?.trim()) fail('Exact target, operation, scope, content hash and attributed approval reference are required');
  if (manifest.precondition?.exists !== false) fail('create-file requires precondition.exists=false');
  if (manifest.readback?.sha256 !== expectedHash) fail('Exact expected readback hash is required');
  const preflightReceipt = await loadRecord(store, required(manifest.preflight, 'action.preflight'));
  if (preflightReceipt.kind !== 'preflight' || preflightReceipt.scope !== scope || (await usable(store, preflightReceipt)).state !== 'reusable') fail('A current successful preflight for the exact scope is required');
  const sandbox = join(store, 'sandbox');
  if (!within(sandbox, target) || target === sandbox) fail('Supported action target must be inside the selected store/sandbox');
  const actualParent = await realpath(dirname(target));
  if (!within(sandbox, actualParent)) fail('Sandbox target parent escapes through a symlink');
  let exists = false;
  try { await lstat(target); exists = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (exists) fail('Target already exists; create-file never overwrites');
  const before = await snapshot([target]);
  if (!preflightReceipt.checks.some(check => check.type === 'file' && relative(check.path, target) === '' && check.exists === false && check.pass)) fail('Preflight must explicitly check the exact missing target');
  const receipt = newRecord('action', scope);
  receipt.action = { mode: opts.execute ? 'execute' : 'simulate', operation: manifest.operation, target, requestedTarget, contentSha256: expectedHash, approval, preflight: preflightReceipt.id, precondition: manifest.precondition, expectedReadback: manifest.readback };
  receipt.dependencies = before;
  if (!opts.execute) {
    receipt.success = true; receipt.action.outcome = 'would-create'; receipt.action.readback = { state: 'simulated', sha256: expectedHash };
  } else {
    await saveRecord(store, { ...receipt, id: receipt.id.replace('action-', 'actionstart-'), success: false, status: 'started', finishedReceipt: receipt.id });
    const handle = await open(target, 'wx', 0o600);
    try { await handle.writeFile(manifest.content); await handle.sync(); } finally { await handle.close(); }
    const observed = hash(await readFile(target));
    receipt.action.readback = { state: 'observed', sha256: observed }; receipt.success = observed === expectedHash;
    receipt.action.outcome = receipt.success ? 'created-and-verified' : 'readback-failed';
    receipt.dependencies = await snapshot([target]);
  }
  await saveRecord(store, receipt);
  emit({ ...projection(receipt), action: receipt.action, evidence: join(store, `${receipt.id}.json`) });
  return receipt.success ? 0 : 1;
}

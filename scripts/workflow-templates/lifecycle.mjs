// Project-scoped workflow adoption. Template code is data until an owner invokes it.
import { readFile, writeFile, mkdir, lstat, realpath, rename, unlink, readdir } from 'node:fs/promises';
import { resolve, relative, dirname, join, isAbsolute, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';

const BINDING = '.agent-os/templates.json';
const hash = value => createHash('sha256').update(value).digest('hex');
const stable = value => JSON.stringify(sort(value));
function sort(value) {
  if (Array.isArray(value)) return value.map(sort);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, sort(value[k])]));
  return value;
}
const fail = message => { throw new Error(message); };
const validId = id => typeof id === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(id);
const semver = value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
const versionParts = value => value.split('.').map(Number);
function compare(a, b) { const x = versionParts(a), y = versionParts(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; }

// These are author-declared semantics, not a claim to infer policy from prose.
export function semanticContract(definition) {
  const contract = definition.semanticContract;
  if (contract === undefined) return null;
  if (!contract || !Number.isSafeInteger(contract.version) || contract.version < 1 ||
      !Array.isArray(contract.facets) || !contract.facets.length || contract.facets.some(value => !validId(value)) ||
      new Set(contract.facets).size !== contract.facets.length || !Array.isArray(contract.sources) || !contract.sources.length ||
      new Set(contract.sources).size !== contract.sources.length ||
      Object.keys(contract).some(key => !['version', 'facets', 'sources'].includes(key))) fail('Invalid semantic contract');
  for (const path of contract.sources) {
    safeRelative(path);
    if (!definition.files.some(file => file.source === path)) fail('Semantic contract source is not declared');
  }
  return { version: contract.version, facets: [...contract.facets].sort(), sources: [...contract.sources].sort() };
}

export function semanticContractHash(definition) { return hash(stable(semanticContract(definition))); }

// Semantic sources are declared UTF8 text; raw package and execution pins remain separate.
export function semanticTextHash(value) {
  const text = typeof value === 'string' ? value : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(value);
  if (text.includes('\0')) fail('Semantic contract sources must be UTF8 text');
  return hash(text.replace(/\r\n/g, '\n'));
}

// Promotion records attributed independent review. This is provenance, not authentication.
function compatibleSemanticReview(definition, prior, sourceHashes) {
  const review = definition.semanticReview;
  return review?.schemaVersion === 1 && review.decision === 'compatible' &&
    review.sourceEncoding === 'utf8-lf-v1' &&
    typeof review.by === 'string' && review.by.trim() && typeof review.note === 'string' && review.note.trim() &&
    ['payloadHash','regressionHash','compatibilityHash'].every(key => /^[0-9a-f]{64}$/.test(review[key] ?? '')) &&
    review.fromVersion === prior.templateVersion && review.contractHash === semanticContractHash(definition) &&
    stable(review.beforeSources) === stable(prior.semanticSourceHashes ?? {}) && stable(review.afterSources) === stable(sourceHashes);
}

function safeRelative(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || /[:*?"<>|\x00-\x1f]/.test(value) || isAbsolute(value)
      || value.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git' || /[ .]$/.test(part)
        || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    fail(`Unsafe repository-relative path: ${value}`);
  }
  return value;
}

// Bindings and private transaction state are never template outputs or watch inputs.
function reserved(path) {
  const value = path.toLowerCase();
  return value === BINDING || value.startsWith(BINDING + '/') || BINDING.startsWith(value + '/')
    || value === '.agent-os/templates-state' || value.startsWith('.agent-os/templates-state/');
}

function overlap(left, right) {
  left = left.toLowerCase(); right = right.toLowerCase();
  return left === right || left.startsWith(right + '/') || right.startsWith(left + '/');
}

async function regularPath(path, directory = false) {
  const absolute = resolve(path);
  const parents = [];
  for (let p = absolute;; p = dirname(p)) { parents.push(p); if (dirname(p) === p) break; }
  for (const p of parents.reverse()) {
    let info;
    try { info = await lstat(p); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    if (info.isSymbolicLink()) {
      const systemAlias = process.platform === 'darwin' && ['/var', '/tmp', '/etc'].includes(p) && await realpath(p) === `/private${p}`;
      if (!systemAlias) fail(`Redirected path is not supported: ${p}`);
      info = await lstat(await realpath(p));
    }
    if (p !== absolute && !info.isDirectory()) fail(`Non-directory ancestor: ${p}`);
    if (p === absolute && (directory ? !info.isDirectory() : !info.isFile())) fail(`Unexpected target type: ${p}`);
  }
  return true;
}

async function bytes(path) { return await regularPath(path) ? await readFile(path) : null; }
async function json(path, fallback) { const data = await bytes(path); return data ? JSON.parse(data) : fallback; }
function under(root, path) { const target = resolve(root, safeRelative(path)); if (relative(root, target).startsWith('..') || isAbsolute(relative(root, target))) fail('Path escaped root'); return target; }

export async function loadCatalog(root) {
  root = resolve(root);
  const path = join(root, 'manifest/workflow-templates.json');
  const catalog = await json(path);
  if (catalog?.version !== 1 || !Array.isArray(catalog.templates)) fail('Invalid workflow template catalog');
  const ids = new Set();
  for (const entry of catalog.templates) {
    if (!validId(entry.id) || ids.has(entry.id) || !semver(entry.latest) || !Array.isArray(entry.versions)) fail('Invalid or duplicate template');
    ids.add(entry.id);
    const versions = new Set();
    for (const version of entry.versions) {
      if (!semver(version.version) || versions.has(version.version) || !Array.isArray(version.files)) fail('Invalid or duplicate template version');
      versions.add(version.version);
      safeRelative(version.root);
      const targets = new Set();
      for (const file of version.files) {
        safeRelative(file.source); safeRelative(file.target);
        const target = file.target.toLowerCase();
        if (reserved(target)) fail('Template targets its own state');
        if ([...targets].some(other => other === target || other.startsWith(target + '/') || target.startsWith(other + '/'))) fail('Duplicate or overlapping template target');
        targets.add(target);
        if (!validId(file.component ?? 'core')) fail('Invalid component');
      }
      semanticContract(version);
    }
    if (!versions.has(entry.latest)) fail('Latest template version is missing');
  }
  return catalog;
}

function parse(args) {
  const options = { command: args.shift() ?? 'list', template: 'autonomous-delivery' };
  const flags = new Set(['apply', 'json']);
  const named = new Set(['project', 'template', 'version', 'channel', 'config', 'components', 'plan-digest', 'source', 'template-source']);
  for (let i = 0; i < args.length; i++) {
    const key = args[i].replace(/^--/, '');
    if (!args[i].startsWith('--') || Object.hasOwn(options, key) && key !== 'template') fail(`Unknown or repeated option: ${args[i]}`);
    if (flags.has(key)) options[key] = true;
    else if (named.has(key) && args[i + 1] && !args[i + 1].startsWith('--')) options[key] = args[++i];
    else fail(`Unknown or missing option: ${args[i]}`);
  }
  if (!validId(options.template)) fail('Invalid template id');
  if (options.channel && !['pinned', 'compatible'].includes(options.channel)) fail('Channel must be pinned or compatible');
  if (options.version && !semver(options.version)) fail('Use a complete version');
  if (options.command !== 'watch' && (options.source || options['template-source'])) fail('Source linkage options belong to watch');
  return options;
}

async function projectRoot(value) {
  if (!value || !isAbsolute(value)) fail('--project requires an absolute path');
  const project = resolve(value);
  if (!await regularPath(project, true)) fail('Project directory is missing');
  return project;
}

export async function projectState(project) {
  project = await projectRoot(project);
  let state;
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    state = join(common, 'agent-os-templates', 'projects', hash(project));
  } catch { state = join(project, '.agent-os/templates-state'); }
  await regularPath(state, true);
  return state;
}

async function bindingAt(project) {
  const binding = await json(join(project, BINDING), { version: 1, adoptions: {} });
  if (binding.version !== 1 || !binding.adoptions || Array.isArray(binding.adoptions)) fail('Invalid project template binding');
  return binding;
}

export async function readAdoption(root, project, id = 'autonomous-delivery') {
  project = await projectRoot(project);
  const binding = await bindingAt(project);
  const adoption = binding.adoptions[id];
  if (!adoption) return null;
  const baseline = await json(join(await projectState(project), `${id}.baseline.json`), {});
  return { ...adoption, record: adoption, baseline, baselines: Object.fromEntries(Object.entries(baseline).map(([p, b]) => [p, Buffer.from(b, 'base64').toString('utf8')])), project, bindingPath: join(project, BINDING) };
}

function configFor(definition, configuration) {
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration)) fail('Configuration must be a JSON object');
  const params = definition.parameters ?? {};
  const values = { ...(definition.defaults ?? {}), ...configuration };
  for (const [key, value] of Object.entries(values)) {
    const rule = params[key];
    if (!rule || !/^[A-Za-z][A-Za-z0-9_]*$/.test(key) || !['string', 'boolean', 'number'].includes(rule.type) || typeof value !== rule.type) fail(`Invalid configuration parameter: ${key}`);
    if (rule.type === 'number' && !Number.isFinite(value)) fail(`Invalid numeric configuration: ${key}`);
    if (typeof value === 'string' && /[\x00-\x1f'"\x60${}]/.test(value)) fail(`Unsafe substitution in ${key}`);
    if (rule.enum && !rule.enum.includes(value) || rule.pattern && !new RegExp(rule.pattern).test(value)) fail(`Unsupported value for ${key}`);
  }
  for (const [key, rule] of Object.entries(params)) if (rule.required && !Object.hasOwn(values, key)) fail(`Missing configuration: ${key}`);
  return values;
}

function render(data, values) {
  return Buffer.from(data.toString('utf8').replace(/\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) fail(`Unconfigured template token: ${key}`);
    return String(values[key]);
  }));
}

function selectComponents(definition, selection, prior) {
  const declared = definition.components ?? [...new Set(definition.files.map(f => f.component ?? 'core'))];
  const names = Array.isArray(declared) ? declared.map(c => typeof c === 'string' ? c : c.id) : Object.keys(declared);
  let picked = selection ? selection.split(',') : prior ?? definition.defaultComponents ?? names.filter(x => !['windows', 'posix'].includes(x));
  if (!selection && !prior && !definition.defaultComponents) {
    const adapter = process.platform === 'win32' ? 'windows' : 'posix';
    if (names.includes(adapter)) picked.push(adapter);
  }
  picked = [...new Set(picked)];
  if (!picked.length || picked.some(x => !names.includes(x)) || picked.includes('windows') && picked.includes('posix')) fail('Invalid component selection');
  if (picked.includes('windows') && process.platform !== 'win32' || picked.includes('posix') && process.platform === 'win32') fail('Incompatible environment adapter');
  const objects = Array.isArray(declared) ? declared.filter(c => typeof c === 'object') : Object.entries(declared).map(([id, v]) => ({ id, ...v }));
  for (const component of objects) if (picked.includes(component.id) && (component.requires ?? []).some(x => !picked.includes(x))) fail(`Missing dependency for component ${component.id}`);
  return picked.sort();
}

async function compatibility(definition, options = {}) {
  const failures = [];
  if (definition.platforms && !definition.platforms.includes(process.platform)) failures.push(`Unsupported platform ${process.platform}`);
  const minimum = Number(String(definition.node ?? '20').match(/\d+/)?.[0]);
  if (!Number.isInteger(minimum)) fail('Invalid minimum Node version');
  if (Number(process.versions.node.split('.')[0]) < minimum) failures.push(`Node ${minimum}+ required`);
  const components = Array.isArray(definition.components) ? definition.components.filter(c => typeof c === 'object') : Object.entries(definition.components ?? {}).map(([id, value]) => ({ id, ...value }));
  const selected = options.selectedComponents ?? selectComponents(definition, options.components);
  const pythonRequirements = [definition.python, ...components.filter(component => selected.includes(component.id)).map(component => component.python)].filter(Boolean);
  for (const requirement of pythonRequirements) {
    if (!/^\d+\.\d+$/.test(requirement)) fail('Python prerequisite must be major.minor');
    const wanted = requirement.split('.').map(Number);
    let available = false;
    for (const executable of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
      try {
        const found = JSON.parse(execFileSync(executable, ['-I', '-S', '-c', 'import sys,json; print(json.dumps(list(sys.version_info[:2])))'],
          { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }));
        if (found[0] > wanted[0] || found[0] === wanted[0] && found[1] >= wanted[1]) { available = true; break; }
      } catch { /* Try the platform's other conventional executable. */ }
    }
    if (!available) failures.push(`Python ${requirement}+ required; no compatible isolated interpreter found`);
  }
  if (options.apply && failures.length) fail(failures.join('; '));
  return failures;
}

function change(path, before, after, reason) {
  return { path, before: before?.toString('base64') ?? null, after: after?.toString('base64') ?? null,
    beforeHash: before ? hash(before) : null, afterHash: after ? hash(after) : null, reason };
}

async function makePlan(root, options) {
  const catalog = await loadCatalog(root);
  const entry = catalog.templates.find(t => t.id === options.template);
  if (!entry) fail('Unknown template');
  const project = await projectRoot(options.project);
  const binding = await bindingAt(project);
  const prior = binding.adoptions[entry.id];
  const command = options.command === 'plan' ? prior ? 'update' : 'adopt' : options.command;
  if (command === 'adopt' && prior) fail('Template already adopted. Use update');
  if (['update', 'remove'].includes(command) && !prior) fail('Template is not adopted');
  if (options.command === 'sync' && (!prior || prior.channel !== 'compatible')) return { project, template: entry.id, command: 'sync', held: 'not-enrolled', operations: [], conflicts: [] };
  const version = command === 'remove' ? prior.templateVersion : options.version ?? (options.command === 'sync' ? entry.versions.filter(v => versionParts(v.version)[0] === versionParts(prior.templateVersion)[0] && compare(v.version, prior.templateVersion) >= 0).sort((a, b) => compare(b.version, a.version))[0]?.version : entry.latest);
  const availableMajor = prior && versionParts(entry.latest)[0] > versionParts(prior.templateVersion)[0] ? entry.latest : null;
  if (options.command === 'sync' && availableMajor && version === prior.templateVersion)
    return { project, template: entry.id, command: 'sync', templateVersion: prior.templateVersion,
      availableVersion: entry.latest, held: 'major-migration-required', operations: [], conflicts: [] };
  const definition = command === 'remove' ? { version, files: [], components: prior.components } : entry.versions.find(v => v.version === version);
  if (!definition) fail('Requested template version does not exist');
  if (prior && compare(version, prior.templateVersion) < 0 && command !== 'remove') fail('Use rollback for older versions');
  const config = command === 'remove' ? prior.config : configFor(definition, options.config ? await json(resolve(options.config)) : prior?.config ?? {});
  const components = selectComponents(definition, options.components, prior?.components);
  const issues = await compatibility(definition, { ...options, selectedComponents: components });
  const conflicts = [...issues];
  const operations = [];
  const baseline = {};
  const sourceHashes = {};
  const oldFiles = prior?.files ?? {};
  const allOwned = Object.entries(binding.adoptions).filter(([id]) => id !== entry.id).flatMap(([id, item]) => Object.keys(item.files ?? {}).map(path => ({ id, path })));
  const selected = command === 'remove' ? [] : definition.files.filter(file => components.includes(file.component ?? 'core'));
  const semantics = command === 'remove' ? null : semanticContract(definition);
  const semanticSourceHashes = {};
  for (const path of semantics?.sources ?? []) {
    const data = await bytes(under(under(root, definition.root), path));
    if (!data) fail(`Missing semantic source: ${path}`);
    semanticSourceHashes[path] = semanticTextHash(data);
  }
  const priorDefinition = prior && entry.versions.find(item => item.version === prior.templateVersion);
  const priorSemantics = prior ? prior.semanticContract ?? (priorDefinition ? semanticContract(priorDefinition) : null) : null;
  const semanticChange = prior && stable(priorSemantics) !== stable(semantics);
  const majorChange = prior && versionParts(version)[0] !== versionParts(prior.templateVersion)[0];
  const semanticSourceChange = prior && semantics && stable(prior.semanticSourceHashes ?? {}) !== stable(semanticSourceHashes);
  const semanticApproval = Boolean(semanticSourceChange && compatibleSemanticReview(definition, prior, semanticSourceHashes));
  const migration = { from: prior?.templateVersion ?? null, to: version, semanticChange: Boolean(semanticChange),
    majorChange: Boolean(majorChange), contractSourceChange: Boolean(semanticSourceChange),
    independentCompatibilityAccepted: semanticApproval,
    explicitReviewRequired: Boolean(prior && (semanticChange || majorChange || semanticSourceChange && !semanticApproval)) };
  if (command !== 'remove' && semanticChange && !majorChange) conflicts.push('Semantic authority, staffing, acceptance or goal-control contract changed. Publish a new major version');
  if (options.command === 'sync' && (semanticChange || majorChange || semanticSourceChange && !semanticApproval))
    conflicts.push('Semantic contract or its declared sources changed. Review an explicit update with its exact plan digest');
  const authority = definition.authority ?? [];
  if (!Array.isArray(authority) || authority.some(value => typeof value !== 'string')) fail('Template authority must be an array of scope names');
  if (options.command === 'sync') {
    const addedTargets = selected.filter(file => !oldFiles[file.target]).map(file => file.target);
    const addedComponents = components.filter(component => !prior.components.includes(component));
    const addedAuthority = authority.filter(value => !(prior.authority ?? []).includes(value));
    if (addedTargets.length || addedComponents.length || addedAuthority.length) conflicts.push(`Automatic update expands enrolled scope. Review update explicitly: ${[...addedTargets, ...addedComponents, ...addedAuthority].join(', ')}`);
  }
  const newFiles = {};
  const expected = {};
  for (const file of selected) {
    if (allOwned.some(other => {
      const previous = other.path.toLowerCase(), next = file.target.toLowerCase();
      return previous === next || previous.startsWith(next + '/') || next.startsWith(previous + '/');
    })) { conflicts.push(`Target already owned by another template: ${file.target}`); continue; }
    const source = under(under(root, definition.root), file.source);
    const data = await bytes(source);
    if (!data) fail(`Missing template source: ${file.source}`);
    sourceHashes[file.source] = hash(data);
    const next = render(data, config), nextHash = hash(next);
    const target = under(project, file.target);
    const current = await bytes(target);
    const currentHash = current ? hash(current) : null;
    expected[file.target] = currentHash;
    baseline[file.target] = next.toString('base64');
    newFiles[file.target] = { hash: nextHash, source: file.source, component: file.component ?? 'core' };
    if (currentHash === nextHash) continue;
    if (!oldFiles[file.target] && current) { conflicts.push(`Unowned existing target: ${file.target}`); continue; }
    if (oldFiles[file.target] && currentHash !== oldFiles[file.target].hash) {
      if (nextHash === oldFiles[file.target].hash && current) continue;
      conflicts.push(`Local and template changes conflict: ${file.target}`); continue;
    }
    operations.push(change(file.target, current, next, current ? 'update' : 'create'));
  }
  for (const [path, file] of Object.entries(oldFiles)) {
    if (newFiles[path]) continue;
    const current = await bytes(under(project, path));
    expected[path] = current ? hash(current) : null;
    if (current && hash(current) !== file.hash) { conflicts.push(`Locally modified removed target: ${path}`); continue; }
    if (current) operations.push(change(path, current, null, 'remove'));
  }
  const beforeBinding = await bytes(join(project, BINDING));
  const nextBinding = structuredClone(binding);
  let sourceRevision;
  try { sourceRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* Fixture or unpacked catalog: hashes remain authoritative. */ }
  if (command === 'remove') delete nextBinding.adoptions[entry.id];
  else nextBinding.adoptions[entry.id] = { templateVersion: version, channel: options.channel ?? prior?.channel ?? 'pinned', components,
    config, configHash: hash(stable(config)), authority, files: newFiles, catalogHash: hash(stable({ entry, sourceHashes })), catalogVersion: catalog.version,
    ...(semantics ? { semanticContract: semantics, semanticSourceHashes, semanticSourceEncoding: 'utf8-lf-v1' } : {}),
    ...(prior?.watches ? { watches: prior.watches } : {}), ...(sourceRevision ? { sourceRevision } : {}) };
  const nextBytes = Buffer.from(JSON.stringify(nextBinding, null, 2) + '\n');
  if (!beforeBinding || !beforeBinding.equals(nextBytes)) operations.push(change(BINDING, beforeBinding, nextBytes, 'binding'));
  const privateBase = join(await projectState(project), `${entry.id}.baseline.json`);
  const privateBefore = await bytes(privateBase);
  const privateNext = command === 'remove' ? null : Buffer.from(JSON.stringify(baseline, null, 2) + '\n');
  const privateOperation = change(`${entry.id}.baseline.json`, privateBefore, privateNext, 'baseline');
  const plan = { schemaVersion: 1, project, template: entry.id, command, templateVersion: version,
    deprecated: definition.deprecated ?? false, replacement: definition.replacement ?? entry.replacement ?? null,
    channel: nextBinding.adoptions[entry.id]?.channel ?? null, components, conflicts, migration, ...(availableMajor ? { availableMajor } : {}),
    operations, privateOperation, expected, catalogHash: hash(stable({ catalog, sourceHashes })) };
  plan.planDigest = hash(stable(plan));
  return plan;
}

// Watch metadata detects legacy implementation changes without acquiring write ownership.
async function watchPlan(root, project, state, options) {
  const catalog = await loadCatalog(root);
  const entry = catalog.templates.find(item => item.id === options.template);
  if (!entry) fail('Unknown template');
  const binding = await bindingAt(project), prior = binding.adoptions[entry.id];
  if (!prior) fail('Adopt the template before linking an implementation');
  const definition = entry.versions.find(version => version.version === prior.templateVersion);
  if (!definition) fail('Adopted template version is unavailable');
  const path = safeRelative(options.source), source = safeRelative(options['template-source']);
  if (reserved(path)) fail('Watch cannot target lifecycle state');
  const declared = definition.files.find(file => file.source === source);
  if (!declared) fail('Template source is not listed in the adopted version');
  const templatePath = under(under(root, definition.root), source), templateData = await bytes(templatePath);
  if (!templateData) fail('Template source is missing');
  const current = await bytes(under(project, path));
  if (!current) fail('Watched project file is missing');
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', path], { cwd: project, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { fail('Watch requires a tracked project file'); }
  const owned = Object.values(binding.adoptions).flatMap(adoption => Object.keys(adoption.files ?? {}));
  if (owned.some(target => overlap(path, target))) fail('Watched file overlaps a managed template output');
  const existing = prior.watches ?? [];
  for (const watch of existing) {
    safeRelative(watch.path); safeRelative(watch.source);
    if (overlap(path, watch.path) && (path !== watch.path || source !== watch.source)) fail('Watch path already has a different mapping');
  }
  const next = structuredClone(binding);
  next.adoptions[entry.id].watches = [...existing.filter(watch => watch.path !== path), { path, source, hash: hash(current) }]
    .sort((a, b) => a.path.localeCompare(b.path));
  const before = await bytes(join(project, BINDING)), after = Buffer.from(JSON.stringify(next, null, 2) + '\n');
  const baselinePath = `${entry.id}.baseline.json`, baseline = await bytes(under(state, baselinePath));
  const operations = before.equals(after) ? [] : [change(BINDING, before, after, 'binding')];
  const plan = { schemaVersion: 1, project, template: entry.id, command: 'watch', templateVersion: prior.templateVersion,
    source: path, templateSource: source, watchHash: hash(current), templateSourceHash: hash(templateData),
    conflicts: [], operations, privateOperation: change(baselinePath, baseline, baseline, 'baseline'),
    catalogHash: hash(stable(catalog)), expected: { [path]: hash(current) } };
  plan.planDigest = hash(stable(plan));
  return plan;
}

function publicPlan(plan) {
  return { ...plan, privateOperation: plan.privateOperation && { path: plan.privateOperation.path, beforeHash: plan.privateOperation.beforeHash, afterHash: plan.privateOperation.afterHash },
    operations: plan.operations.map(({ before, after, ...op }) => op) };
}

async function atomic(path, contents) {
  await regularPath(path);
  await mkdir(dirname(path), { recursive: true });
  if (contents === null) { try { await unlink(path); } catch (error) { if (error.code !== 'ENOENT') throw error; } return; }
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, Buffer.from(contents, 'base64'), { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally { try { await unlink(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
}

async function lock(state, fn, recover = false) {
  await regularPath(state, true);
  await mkdir(state, { recursive: true });
  const file = join(state, 'lifecycle.lock');
  const owner = join(file, 'owner.json');
  if (recover && await regularPath(file, true)) {
    const previous = await json(owner);
    if (!previous || previous.host !== hostname() || !Number.isSafeInteger(previous.pid) || previous.pid < 1) fail('Unknown lock ownership. Preserve its evidence');
    let alive = true;
    try { process.kill(previous.pid, 0); } catch (error) { if (error.code === 'ESRCH') alive = false; else throw error; }
    if (alive) fail('Template transaction owner is still running');
    const { rmdir } = await import('node:fs/promises');
    await unlink(owner); await rmdir(file);
  }
  let acquired = false;
  try {
    await mkdir(file); acquired = true;
    await writeFile(owner, JSON.stringify({ pid: process.pid, host: hostname(), started: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
    return await fn();
  }
  catch (error) { if (!acquired && error.code === 'EEXIST') fail('Template transaction is already active or interrupted. Inspect the retained receipt before recovery'); throw error; }
  finally { if (acquired) { const { rmdir } = await import('node:fs/promises'); try { await unlink(owner); } catch (error) { if (error.code !== 'ENOENT') throw error; } await rmdir(file); } }
}

async function unfinished(state) {
  const folder = join(state, 'receipts');
  if (!await regularPath(folder, true)) return [];
  const found = [];
  for (const file of await readdir(folder)) { const receipt = await json(join(folder, file)); if (receipt?.status === 'started' || receipt?.status === 'recovery-required') found.push({ file, status: receipt.status }); }
  return found;
}

async function perform(state, plan) {
  const all = [...plan.operations.map(op => ({ ...op, target: under(plan.project, op.path) })), { ...plan.privateOperation, target: join(state, plan.privateOperation.path) }];
  const receiptPath = join(state, 'receipts', `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.json`);
  await mkdir(dirname(receiptPath), { recursive: true });
  const receipt = { version: 1, id: plan.planDigest, project: plan.project, template: plan.template, command: plan.command,
    status: 'started', created: new Date().toISOString(), operations: all };
  await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    for (const op of all) {
      const actual = await bytes(op.target);
      if ((actual ? hash(actual) : null) !== op.beforeHash) fail(`Target changed after plan: ${op.path}`);
      await atomic(op.target, op.after);
      const result = await bytes(op.target);
      if ((result ? hash(result) : null) !== op.afterHash) fail(`Write readback failed: ${op.path}`);
    }
    receipt.status = 'applied';
  } catch (error) {
    receipt.error = error.message;
    receipt.status = 'rolled-back';
    for (const op of [...all].reverse()) {
      const now = await bytes(op.target);
      const actual = now ? hash(now) : null;
      if (actual === op.afterHash) await atomic(op.target, op.before);
      else if (actual !== op.beforeHash) receipt.status = 'recovery-required';
    }
    await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
    throw Object.assign(error, { receipt: receiptPath });
  }
  await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
  return receiptPath;
}

async function rollbackPlan(project, state, options) {
  const folder = join(state, 'receipts');
  if (!await regularPath(folder, true)) fail('No receipt to roll back');
  const records = [];
  for (const name of await readdir(folder)) { const file = join(folder, name), receipt = await json(file); if (receipt?.template === options.template && ['applied', 'started', 'recovery-required'].includes(receipt.status)) records.push({ file, receipt }); }
  records.sort((a, b) => b.receipt.created.localeCompare(a.receipt.created));
  if (!records.length) fail('No applied receipt to roll back');
  const selected = records[0];
  const conflicts = [], operations = [];
  let privateOperation;
  for (const op of selected.receipt.operations) {
    const target = op.reason === 'baseline' ? under(state, op.path) : under(project, op.path);
    const current = await bytes(target);
    const currentHash = current ? hash(current) : null;
    if (['started', 'recovery-required'].includes(selected.receipt.status) && currentHash === op.beforeHash) continue;
    if (currentHash !== op.afterHash) conflicts.push(`Target changed since receipt: ${op.path}`);
    const reverse = { path: op.path, before: op.after, after: op.before, beforeHash: op.afterHash, afterHash: op.beforeHash, reason: op.reason };
    if (op.reason === 'baseline') privateOperation = reverse; else operations.push(reverse);
  }
  if (!privateOperation) {
    const path = `${options.template}.baseline.json`, value = await bytes(under(state, path));
    privateOperation = change(path, value, value, 'baseline');
  }
  const plan = { schemaVersion: 1, project, template: options.template, command: 'rollback', conflicts, operations, privateOperation, rollbackReceipt: selected.file };
  plan.planDigest = hash(stable(plan));
  return plan;
}

export async function lifecycle(root, args = []) {
  const options = parse([...args]);
  root = resolve(root);
  const catalog = await loadCatalog(root);
  if (options.command === 'list') return { version: 1, templates: catalog.templates.map(({ id, name, description, latest }) => ({ id, name, description, latest })) };
  if (options.command === 'inspect') {
    const entry = catalog.templates.find(t => t.id === options.template);
    if (!entry) fail('Unknown template');
    return { ...entry, compatibility: await compatibility(entry.versions.find(v => v.version === (options.version ?? entry.latest))) };
  }
  const project = await projectRoot(options.project);
  const state = await projectState(project);
  if (['status', 'diagnose'].includes(options.command)) {
    const binding = await bindingAt(project);
    const adoptions = [];
    for (const [id, adoption] of Object.entries(binding.adoptions)) {
      const entry = catalog.templates.find(t => t.id === id);
      const definition = entry?.versions.find(version => version.version === adoption.templateVersion);
      const prerequisites = definition ? await compatibility(definition, { selectedComponents: adoption.components }) : ['Adopted version is unavailable in the current catalog'];
      const drift = [];
      for (const [path, info] of Object.entries(adoption.files)) { const current = await bytes(under(project, path)); if ((current ? hash(current) : null) !== info.hash) drift.push(path); }
      const watchDrift = [];
      for (const watch of adoption.watches ?? []) {
        safeRelative(watch.source);
        if (reserved(watch.path)) fail('Invalid watched lifecycle path');
        const current = await bytes(under(project, watch.path));
        if ((current ? hash(current) : null) !== watch.hash) watchDrift.push({ path: watch.path, source: watch.source, state: current ? 'changed' : 'missing' });
        else if (!definition?.files.some(file => file.source === watch.source)) watchDrift.push({ path: watch.path, source: watch.source, state: 'source-unavailable' });
      }
      adoptions.push({ id, version: adoption.templateVersion, latest: entry?.latest ?? null, channel: adoption.channel, components: adoption.components,
        state: !entry ? 'unavailable' : drift.length || watchDrift.length ? 'customized' : adoption.templateVersion === entry.latest ? 'current' : 'update-available', drift, watchDrift, prerequisites,
        deprecated: definition?.deprecated ?? false, replacement: definition?.replacement ?? entry?.replacement ?? null,
        sourceRevision: adoption.sourceRevision ?? null });
    }
    return { project, adoptions, pendingTransactions: await unfinished(state), stateDirectory: state };
  }
  if (!['plan', 'adopt', 'update', 'remove', 'sync', 'rollback', 'watch'].includes(options.command)) fail(`Unknown lifecycle command: ${options.command}`);
  const make = () => options.command === 'rollback' ? rollbackPlan(project, state, options) : options.command === 'watch' ? watchPlan(root, project, state, options) : makePlan(root, options);
  const preview = await make();
  if (!options.apply || preview.held) return publicPlan(preview);
  if (!options['plan-digest'] && options.command !== 'sync') fail('--apply requires --plan-digest from the exact preview');
  if (options['plan-digest'] && preview.planDigest !== options['plan-digest']) fail('Plan digest changed. Preview again');
  return lock(state, async () => {
    const pending = await unfinished(state);
    if (pending.length && options.command !== 'rollback') fail('Interrupted template transaction needs recovery');
    const fresh = await make();
    if (fresh.planDigest !== preview.planDigest) fail('Inputs changed while waiting for transaction lock');
    if (fresh.conflicts.length) return { ...publicPlan(fresh), applied: false };
    if (!fresh.operations.length && fresh.privateOperation.beforeHash === fresh.privateOperation.afterHash) return { ...publicPlan(fresh), applied: true, unchanged: true };
    const receipt = await perform(state, fresh);
    if (fresh.rollbackReceipt) {
      const original = await json(fresh.rollbackReceipt); original.status = 'reverted';
      await writeFile(fresh.rollbackReceipt, JSON.stringify(original, null, 2) + '\n');
    }
    return { ...publicPlan(fresh), applied: true, receipt };
  }, options.command === 'rollback');
}

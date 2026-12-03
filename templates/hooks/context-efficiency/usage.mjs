import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { link, lstat, open, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const count = v => Number.isSafeInteger(v) && v >= 0;
const tokenFields = ['input_tokens','cached_input_tokens','cache_write_input_tokens','output_tokens','reasoning_output_tokens','total_tokens'];
const hmac = (key, label, value) => createHmac('sha256', key).update(label).update('\0').update(value).digest('hex');

// Anthropic Messages usage shape, supplied by an explicit local adapter; Claude Code
// PostToolUse is not a documented model-usage hook and is never treated as one.
export function claudeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const fields = ['input_tokens','cache_creation_input_tokens','cache_read_input_tokens','output_tokens'];
  if (!fields.every(k => count(usage[k]))) return null;
  return Object.fromEntries(fields.map(k => [k, usage[k]]));
}
export function codexUsage(event, key) {
  if (event?.hook_event_name !== 'PostModelRequest' || !['completed','failed','cancelled'].includes(event.status)) return null;
  if (!['session_id','turn_id'].every(k => typeof event[k] === 'string' && event[k].length && event[k].length <= 4096)) return null;
  if (event.agent_id != null && (typeof event.agent_id !== 'string' || !event.agent_id.length || event.agent_id.length > 4096)) return null;
  const usage = event.token_usage;
  if (usage !== null && (typeof usage !== 'object' || Array.isArray(usage))) return null;
  let counters = null;
  if (usage !== null) {
    if (!usage || !['input_tokens','cached_input_tokens','output_tokens','reasoning_output_tokens','total_tokens'].every(k => count(usage[k]))) return null;
    if (usage.cached_input_tokens > usage.input_tokens || usage.reasoning_output_tokens > usage.output_tokens || (usage.cache_write_input_tokens !== undefined && !count(usage.cache_write_input_tokens))) return null;
    counters = Object.fromEntries(tokenFields.filter(k => usage[k] !== undefined).map(k => [k, usage[k]]));
  }
  return { schema: 1, provider: 'codex', source: 'PostModelRequest', session: hmac(key, 'session', event.session_id), turn: hmac(key, 'turn', event.turn_id), actor: hmac(key, 'actor', event.agent_id == null ? 'role:main' : `id:${event.agent_id}`), status: event.status, usage: counters, aggregation: 'attempt-id-unavailable-do-not-sum-without-external-deduplication' };
}
async function storeDirectory(dir) {
  if (!dir) return null;
  const root = await realpath(dir);
  const info = await stat(root);
  if (!info.isDirectory() || root === parse(root).root || root === await realpath(homedir()) || root === await realpath(tmpdir())) throw new Error('select a dedicated private store');
  if (process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('store must be private');
  const result = spawnSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true });
  if (result.error || result.status === null) throw new Error('git unavailable');
  if (result.status === 0) throw new Error('store inside git');
  if (result.status !== 128 || !/not a git repository/i.test(result.stderr)) throw new Error('cannot verify store');
  return root;
}
async function storeKey(root) {
  const path = join(root, '.usage-key');
  try { await lstat(path); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const temp = join(root, randomUUID() + '.tmp');
    await writeFile(temp, randomBytes(32), {flag:'wx', mode:0o600});
    try { await link(temp, path); }
    catch (race) { if (race.code !== 'EEXIST') throw race; }
    finally { await unlink(temp); }
  }
  const info = await lstat(path);
  if (!info.isFile() || info.size !== 32 || (process.platform !== 'win32' && (info.mode & 0o077))) throw new Error('invalid key file');
  const value = await readFile(path);
  if (value.length !== 32) throw new Error('invalid key');
  return value;
}
export async function ingest(event, directory) {
  const root = await storeDirectory(directory);
  if (!root || !codexUsage(event, Buffer.alloc(32))) return false;
  const record = codexUsage(event, await storeKey(root));
  if (!record) return false;
  const handle = await open(join(root, `usage-${randomUUID()}.json`), 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(record) + '\n'); } finally { await handle.close(); }
  return true;
}
// Explicit adapter, not a Claude Code lifecycle event. attempt_id must identify a
// disjoint provider response and be unique within the session.
export async function ingestClaude(event, directory) {
  const root = await storeDirectory(directory);
  if (!root || !event || !['session_id','turn_id','attempt_id'].every(k => typeof event[k] === 'string' && event[k].length > 0 && event[k].length <= 4096)) return false;
  if (event.agent_id != null && (typeof event.agent_id !== 'string' || !event.agent_id.length || event.agent_id.length > 4096)) return false;
  const usage = claudeUsage(event.usage);
  if (!usage) return false;
  const key = await storeKey(root);
  const attempt = hmac(key, 'attempt', JSON.stringify([event.session_id, event.attempt_id]));
  const record = { schema: 1, provider: 'claude', source: 'explicit-usage-adapter', session: hmac(key, 'session', event.session_id), turn: hmac(key, 'turn', event.turn_id), actor: hmac(key, 'actor', event.agent_id == null ? 'role:main' : `id:${event.agent_id}`), attempt, usage, aggregation: 'deduplicated-by-caller-supplied-attempt-id' };
  try { const handle = await open(join(root, `usage-${attempt}.json`), 'wx', 0o600); try { await handle.writeFile(JSON.stringify(record) + '\n'); } finally { await handle.close(); } }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
  return true;
}
async function stdin() { let text = ''; for await (const chunk of process.stdin) { text += chunk; if (text.length > 1048576) throw new Error('input too large'); } return JSON.parse(text); }
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { const event = await stdin(); if (process.argv[2] === 'claude') await ingestClaude(event, process.env.AGENT_CONTEXT_USAGE_STORE); else if (process.argv.length === 2) await ingest(event, process.env.AGENT_CONTEXT_USAGE_STORE); } catch { /* Never write hook data or errors to stdout/stderr. */ }
}

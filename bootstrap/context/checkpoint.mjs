import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

function identifier(id) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(id) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id)) throw new Error('Invalid checkpoint identifier');
  return id;
}

function validate(record) {
  const keys = ['stage', 'owner', 'revision', 'next', 'proof', 'open'];
  if (!record || Object.keys(record).some(k => !keys.includes(k))) throw new Error('Unknown checkpoint field');
  if (!['active', 'blocked', 'ready', 'accepted'].includes(record.stage)) throw new Error('Invalid reported stage');
  for (const key of ['owner', 'revision', 'next']) {
    if (typeof record[key] !== 'string' || !record[key].trim() || record[key].length > 800) throw new Error('Invalid ' + key);
  }
  for (const key of ['open', 'proof']) {
    if (!Array.isArray(record[key]) || record[key].length > 16 || record[key].some(s => typeof s !== 'string' || !s.trim() || s.length > 500)) throw new Error('Invalid ' + key);
  }
  if (record.stage === 'accepted' && (!record.proof.length || record.open.length)) throw new Error('Accepted handoffs need evidence references and no unresolved criteria');
  if (Buffer.byteLength(JSON.stringify(record)) > 8192) throw new Error('Checkpoint exceeds 8 KiB; use evidence references');
}

export async function checkpoint(mode, options) {
  if (!options.store) throw new Error('Select an explicit task evidence directory');
  if (!['save','show'].includes(mode) || Object.keys(options).some(k => !['store','id','after',...(mode === 'save' ? ['input'] : [])].includes(k))) throw new Error('Invalid checkpoint operation or option');
  if (options.after !== undefined && !/^(0|[1-9]\d{0,9})$/.test(String(options.after))) throw new Error('Invalid checkpoint generation');
  const id = identifier(options.id);
  const store = resolve(options.store);
  if (mode === 'save') await mkdir(store, { recursive: true, mode: 0o700 });
  const dir = join(await realpath(store), id);
  if (mode === 'save') await mkdir(dir, { recursive: true, mode: 0o700 });
  if ((await lstat(dir)).isSymbolicLink()) throw new Error('Checkpoint directory must be owned directly under the selected store');
  const revisions = (await readdir(dir)).filter(s => /^\d{10}\.json$/.test(s)).sort();
  const generation = revisions.length ? Number(revisions.at(-1).slice(0, 10)) : 0;
  if (mode === 'show') {
    if (!generation) throw new Error('No checkpoint available');
    if (options.after !== undefined && Number(options.after) === generation) return { id, generation, changed: false };
    const path = join(dir, revisions.at(-1));
    const info = await lstat(path);
    if (!info.isFile() || info.size > 8193) throw new Error('Invalid checkpoint file');
    const record = JSON.parse(await readFile(path, 'utf8'));
    validate(record);
    return { id, generation, changed: true, reported: record };
  }
  if (mode !== 'save' || options.after === undefined || Number(options.after) !== generation) throw new Error('Read the latest checkpoint and supply its generation with --after (zero for a new task)');
  const record = JSON.parse((await readFile(options.input, 'utf8')).replace(/^\uFEFF/u, ''));
  validate(record);
  const temp = join(dir, randomUUID() + '.tmp');
  const name = String(generation + 1).padStart(10, '0') + '.json';
  await writeFile(temp, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 });
  try { await link(temp, join(dir, name)); } finally { await unlink(temp); }
  return { id, generation: generation + 1, source: join(dir, name) };
}

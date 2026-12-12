// Session-driven due dates. A failed attempt never advances a successful check.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const periods = { drift: 1, tools: 7, skills: 14 };

export function due(times, now) {
  return Object.entries(periods).filter(([id, days]) => {
    const age = now - times[id];
    return !Number.isFinite(age) || age < 0 || age >= days * 86400000;
  }).map(([id]) => id);
}

function main(args) {
  const state = join(homedir(), '.agent-os');
  const dir = join(state, 'maintenance');
  for (const path of [state, dir]) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && !info.isDirectory()) throw Error('Unexpected maintenance root');
  }
  const times = {};
  for (const id of Object.keys(periods)) {
    const file = join(dir, id + '.jsonl');
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isFile() || info.nlink !== 1) throw Error('Unexpected maintenance receipt');
    const last = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1));
    if (last.id !== id || !Number.isSafeInteger(last.at)) throw Error('Invalid maintenance receipt');
    times[id] = last.at;
  }
  const [action, id, revision] = args;
  if (args.length) {
    if (args.length !== 3 || action !== 'complete' || !Object.hasOwn(periods, id) ||
        !/^[a-f0-9]{40}$/.test(revision)) throw Error('Usage: maintenance.mjs [complete drift|tools|skills FULL_SHA]');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const receipt = { id, revision, at: Date.now(), run: randomUUID() };
    writeFileSync(join(dir, id + '.jsonl'), JSON.stringify(receipt) + '\n', {flag:'a',mode:0o600});
    times[id] = receipt.at;
  }
  console.log(JSON.stringify({ due: due(times, Date.now()), lastSuccess: times }));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

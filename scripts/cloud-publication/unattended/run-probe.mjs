import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildEmbeddedProbeCommand} from './probe-command.mjs';

// Execute the very same program and preserve inherited original streams/exit.
// The caller checks both source files before this module or its import is loaded.
export function runProbe(revision, nonce, spawn = spawnSync) {
  const command = buildEmbeddedProbeCommand({currentRevision: revision, nonce}, nonce);
  const result = spawn('bash', ['--noprofile', '--norc', '-c', command], {stdio: 'inherit', windowsHide: true});
  if (result.error) throw result.error;
  return Number.isInteger(result.status) ? result.status : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw Error('Expected exact revision and nonce');
    process.exitCode = runProbe(process.argv[2], process.argv[3]);
  } catch (error) {
    process.stderr.write(String(error.message || error) + '\n');
    process.exitCode = 1;
  }
}

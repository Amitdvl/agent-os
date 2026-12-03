import { pathToFileURL } from 'node:url';
import { capture } from './capture.mjs';
import { emit } from './common.mjs';
import { accept, action, inspect, preflight, reuse, search } from './records.mjs';

export async function runEvidence(argv) {
  const [command, ...args] = argv;
  try {
    if (command === 'capture') return await capture(args);
    if (command === 'accept') return await accept(args);
    if (command === 'inspect') return await inspect(args);
    if (command === 'reuse') return await reuse(args);
    if (command === 'reconcile') return await reuse(args, true);
    if (command === 'search') return await search(args);
    if (command === 'preflight') return await preflight(args);
    if (command === 'action') return await action(args);
    if (command === 'help' || command === '--help') {
      emit({ commands: ['capture', 'accept', 'inspect', 'reuse', 'reconcile', 'search', 'preflight', 'action'], documentation: 'docs/context-evidence.md', privacy: 'Explicit private --store outside any Git checkout; raw logs and argv are never portable assets' });
      return 0;
    }
    throw new Error(`Unknown evidence command: ${command ?? '(missing)'}`);
  } catch (error) {
    emit({ success: false, error: error.message, code: error.code ?? 'EVIDENCE_ERROR' });
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await runEvidence(process.argv.slice(2));

import { spawnSync } from 'node:child_process';

// Compare serialized native paths/operation IDs without changing their other
// content. This is deliberately not case folding or filesystem resolution.
export const portablePath = value => value.replaceAll('\\', '/');
export const textLF = value => value.replace(/\r\n/g, '\n');

// A command existing on PATH is insufficient on Windows: Store aliases can
// exist but fail to launch Python. Verify a Python 3 interpreter, then use its
// exact executable for the fixture suite. Missing Python remains a hard failure.
export function pythonExecutable() {
  const candidates = process.platform === 'win32'
    ? [['python', []], ['py', ['-3']], ['python3', []]]
    : [['python3', []], ['python', []]];
  for (const [command, prefix] of candidates) {
    const result = spawnSync(command, [...prefix, '-c', 'import json,sys; print(json.dumps([sys.version_info.major,sys.executable]))'], { encoding: 'utf8', timeout: 10000 });
    if (result.status !== 0) continue;
    try {
      const [major, executable] = JSON.parse(result.stdout);
      if (major === 3 && typeof executable === 'string' && executable) return executable;
    } catch { /* Try the next supported command, not an unverified alias. */ }
  }
  throw new Error('A working Python 3 interpreter is required for the fixture suite.');
}

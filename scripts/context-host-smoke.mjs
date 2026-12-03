import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

// An explicit, offline-intended integration smoke: no prompt or turn is sent.
export async function smoke() {
  const base = await mkdtemp(join(tmpdir(), 'agent-os-host-smoke-'));
  const home = join(base, 'home'), fixture = join(base, 'fixture');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  let child, lines;
  try {
    await mkdir(home); await mkdir(fixture);
    await writeFile(join(fixture, 'README.md'), 'synthetic fixture\n');
    // JSON string syntax is valid TOML basic string syntax for these paths.
    const args = [join(root, 'bootstrap/cli.mjs'), 'context', 'serve', '--root', fixture];
    const config = `[mcp_servers.fixture]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify(args)}\n`;
    await writeFile(join(home, 'config.toml'), config);
    // No inherited Codex settings, credentials, session identifiers, or proxy bypasses.
    const env = Object.fromEntries(['PATH','SystemRoot','WINDIR','TEMP','TMP','PATHEXT'].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
    Object.assign(env, { CODEX_HOME: home, HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1', NO_PROXY: '' });
    child = spawn(process.platform === 'win32' ? 'codex.exe' : 'codex', ['app-server'], { env, stdio: ['pipe','pipe','ignore'], windowsHide: true });
    lines = createInterface({ input: child.stdout });
    const pending = new Map();
    lines.on('line', line => {
      let data; try { data = JSON.parse(line); } catch { return; }
      if (pending.has(data.id)) { const done = pending.get(data.id); pending.delete(data.id); done(data); }
    });
    const closed = new Promise(resolveExit => { child.once('exit', resolveExit); child.once('error', resolveExit); });
    const request = async (id, method, params) => {
      const reply = new Promise(resolveReply => pending.set(id, resolveReply));
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      const result = await Promise.race([reply, closed.then(() => { throw new Error('app-server stopped'); }), new Promise((_, reject) => setTimeout(() => reject(new Error('app-server timeout')), 15000).unref())]);
      if (result.error) throw new Error(`app-server rejected ${method}`);
      return result.result;
    };
    const init = await request(1, 'initialize', { clientInfo: { name: 'agent-os-fixture-smoke', version: '1' }, capabilities: { experimentalApi: true } });
    if (resolve(init.codexHome) !== resolve(home)) throw new Error('unexpected Codex home');
    child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    const thread = await request(2, 'thread/start', { cwd: fixture, ephemeral: true, sandbox: 'read-only' });
    if (!thread.thread?.ephemeral || !thread.thread?.id) throw new Error('ephemeral thread unavailable');
    const listed = await request(3, 'mcpServerStatus/list', { threadId: thread.thread.id, detail: 'toolsAndAuthOnly' });
    const server = listed.data?.find(item => item.name === 'fixture');
    if (listed.data?.length !== 1 || !server || Object.keys(server.tools ?? {}).join() !== 'project_view') throw new Error('unexpected tool inventory');
    const called = await request(4, 'mcpServer/tool/call', { server: 'fixture', threadId: thread.thread.id, tool: 'project_view', arguments: { view: 'project' } });
    if (called.isError || called.content?.length !== 1 || called.content[0].type !== 'text') throw new Error('tool call failed');
    const result = JSON.parse(called.content[0].text);
    if (result.view !== 'project' || JSON.stringify(result.routes) !== '["README.md"]') throw new Error('unexpected fixture result');
    child.stdin.end();
    const code = await Promise.race([closed, new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 10000).unref())]);
    if (code !== 0) throw new Error('app-server shutdown failed');
    return { host: 'codex-app-server', discovery: 'passed', project_view: 'passed', isolation: 'temporary-home-and-ephemeral-fixture', modelTurns: 0, caveat: 'proxy settings do not constitute an OS network firewall' };
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill(); await Promise.race([once(child, 'exit').catch(() => {}), new Promise(r => setTimeout(r, 3000))]); }
    lines?.close();
    // base is an absolute path created by mkdtemp beneath the operating system temp directory.
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  smoke().then(result => process.stdout.write(JSON.stringify(result) + '\n')).catch(error => { process.stderr.write(`Host smoke failed: ${error.message}\n`); process.exitCode = 1; });
}

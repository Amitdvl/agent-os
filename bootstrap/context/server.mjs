import { homedir } from 'node:os';
import { realpath, stat } from 'node:fs/promises';
import { parse } from 'node:path';
import { query, views } from './query.mjs';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const tool = {
  name: 'project_view',
  description: 'Read a bounded view in the selected project. Use project to discover routes, file for UTF-8 byte pages, json for exact JSON Pointers/row ID/fields, git for status/files/changes pages, worker for a saved status response. Full evidence stays in its source.',
  inputSchema: { type: 'object', required: ['view'], additionalProperties: false, properties: {
    from: { type: 'integer', minimum: 1, description: 'Starting line number for the lines view' },
    failureOffset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Worker failure index. Pass nextFailureOffset with the previous cursor in at. Use after separately for polling.' },
    view: { enum: views }, route: { type: 'string' }, path: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, description: 'File: 4–8192 UTF-8 bytes; lines: 1–200. Oversized file requests return retry options with the snapshot.' }, at: { type: 'string' }, pointer: { type: 'string' }, key: { type: 'string' }, id: { type: 'string', description: 'JSON-encoded scalar row identifier' }, fields: { type: 'array', items: { type: 'string' } }, mode: { enum: ['files','status','changes'] }, base: { type: 'string' }, after: { type: 'string' }, threadId: { type: 'string', description: 'Expected worker thread identity' }, turnId: { type: 'string', description: 'Expected worker turn identity, especially for an item continuation' }
  } }, annotations: { readOnlyHint: true, openWorldHint: false }
};

async function* messages(input) {
  let line = '';
  input.setEncoding('utf8');
  for await (const chunk of input) {
    const lines = chunk.split('\n');
    for (let i = 0; i < lines.length; i++) {
      line += lines[i];
      if (Buffer.byteLength(line) > 65536) throw new Error('MCP input exceeds 64 KiB');
      if (i < lines.length - 1) { if (line.trim()) yield line; line = ''; }
    }
  }
  if (line.trim()) yield line;
}

export async function serve(root, input = process.stdin, output = process.stdout) {
  if (!root) throw new Error('Select one project directory with --root');
  root = await realpath(root);
  if (root === parse(root).root || root === await realpath(homedir()) || !(await stat(root)).isDirectory()) throw new Error('Select a dedicated project directory');
  let initialized = false;
  const send = async value => { if (!output.write(JSON.stringify(value) + '\n')) await new Promise(resolve => output.once('drain', resolve)); };
  for await (const line of messages(input)) {
    let req;
    try { req = JSON.parse(line); } catch { await send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }); continue; }
    if (!req || req.jsonrpc !== '2.0' || typeof req.method !== 'string') { await send({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}}); continue; }
    if (!Object.hasOwn(req,'id')) continue;
    const envelope = { jsonrpc: '2.0', id: req.id };
    let result;
    if (req.method === 'initialize') {
      initialized = true;
      result = { protocolVersion: versions.includes(req.params?.protocolVersion) ? req.params.protocolVersion : versions[0], capabilities: { tools: {} }, serverInfo: { name: 'agent-os-context', version: '1.0.0' } };
    } else if (req.method === 'ping') result = {};
    else if (!initialized) { await send({...envelope,error:{code:-32600,message:'Initialize first'}}); continue; }
    else if (req.method === 'tools/list') result = { tools: [tool] };
    else if (req.method === 'tools/call' && req.params?.name === tool.name) {
      try {
        const {view, ...options} = req.params.arguments ?? {};
        const data = await query(root, view, options);
        result = { content: [{ type: 'text', text: JSON.stringify(data) }] };
      } catch (e) { result = { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: e.message.slice(0, 800), code: e.code, signal: e.signal }) }] }; }
    } else { await send({...envelope,error:{code:req.method === 'tools/call' ? -32602 : -32601,message:'Unsupported tool or method'}}); continue; }
    await send({ ...envelope, result });
  }
}

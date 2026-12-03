import { pathToFileURL } from 'node:url';
const object = x => x && typeof x === 'object' && !Array.isArray(x);
const noErrors = value => {
  if (typeof value === 'string' && /\b(error|failed|failure|exception|fatal)\b/i.test(value)) return false;
  if (Array.isArray(value)) return value.every(noErrors);
  if (!object(value)) return true;
  for (const [key, item] of Object.entries(value)) {
    if (['error','errors','isError','is_error'].includes(key) && item !== null && item !== false && !(Array.isArray(item) && !item.length)) return false;
    if (key === 'status' && (typeof item === 'string' ? /^(failed|error|cancelled|canceled|interrupted|aborted)$/i.test(item) : object(item) && /^(failed|error|cancelled|canceled|interrupted|aborted)$/i.test(item.type ?? ''))) return false;
    if (!noErrors(item)) return false;
  }
  return true;
};
export function project(event, host, configuredTool) {
  const tool = 'mcp__codex_app__read_thread';
  if (configuredTool !== tool || event?.hook_event_name !== 'PostToolUse' || event.tool_name !== tool || !['codex','claude'].includes(host)) return null;
  const input = event.tool_input;
  if (!object(input) || input.includeTurns !== false || typeof input.threadId !== 'string' || !input.threadId || Object.keys(input).some(k => !['threadId','hostId','includeTurns'].includes(k))) return null;
  const response = event.tool_response;
  if (!object(response) || response.isError === true || Object.keys(response).some(k => !['content','isError'].includes(k)) || !Array.isArray(response.content) || response.content.length !== 1 || response.content[0]?.type !== 'text' || typeof response.content[0].text !== 'string') return null;
  let body;
  try { body = JSON.parse(response.content[0].text); } catch { return null; }
  if (!object(body) || !object(body.thread) || !noErrors(body) || Object.keys(body).some(k => !['thread','turns','page'].includes(k)) || (body.turns !== undefined && (!Array.isArray(body.turns) || body.turns.length !== 0))) return null;
  const t = body.thread;
  if (t.id !== input.threadId || (input.hostId !== undefined && t.hostId !== input.hostId) || Object.keys(t).some(k => !['id','hostId','title','kind','status','preview','createdAt','updatedAt'].includes(k))) return null;
  if (!['string','object'].includes(typeof t.status) || t.status === null) return null;
  const status = typeof t.status === 'string' ? t.status : t.status.type;
  if (typeof status !== 'string' || status.length > 100 || (object(t.status) && Object.keys(t.status).some(k => !['type','activeFlags'].includes(k)))) return null;
  const reduced = { kind: 'worker-status', notice: 'Status only; not acceptance evidence. Read the source for details.', thread: Object.fromEntries(['id','hostId','title','kind','status'].filter(k => t[k] !== undefined).map(k => [k,t[k]])), ...(body.page !== undefined ? { page: body.page } : {}) };
  const text = JSON.stringify(reduced);
  if (Buffer.byteLength(text) > 6000 || Buffer.byteLength(text) >= Buffer.byteLength(response.content[0].text)) return null;
  if (host === 'codex') return { decision: 'block', reason: text };
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: [{ type: 'text', text }] } };
}
async function stdin() { let text = ''; for await (const chunk of process.stdin) { text += chunk; if (text.length > 1048576) throw new Error('input too large'); } return JSON.parse(text); }
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { const result = project(await stdin(), process.argv[2], process.env.AGENT_CONTEXT_STATUS_TOOL); if (result) process.stdout.write(JSON.stringify(result) + '\n'); } catch { /* Preserve original on unsupported events. */ }
}

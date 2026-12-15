import {readFileSync, writeFileSync, renameSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const home = fileURLToPath(new URL('.', import.meta.url));
const {origin, task} = JSON.parse(readFileSync(join(home,'binding.json'),'utf8'));
if (process.argv[2] !== origin) process.exit(2);
let buffer = Buffer.alloc(0), connected = false, sent = null;
let current, ready = false;
function allowed(job) {
  try {
    const data = readFileSync(join(home,'..','evidence','current-release.json'));
    const decision = JSON.parse(data);
    return job.expiry > Date.now() && job.expiry <= decision.expires && decision.decision === 'GO' &&
      createHash('sha256').update(data).digest('hex') === job.clearance;
  } catch { return false; }
}
function record(status, more = {}) {
  writeFileSync(join(home,'status.json'),JSON.stringify({status,at:new Date().toISOString(),...more}));
}
function send(message) {
  const data = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  process.stdout.write(Buffer.concat([header,data]));
}
function tick() {
  if (connected && ready && !sent) {
    const path = join(home,'consumed-'+process.pid+'-'+Date.now()+'.json');
    try {
      renameSync(join(home,'job.json'),path);
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    const job = JSON.parse(readFileSync(path,'utf8'));
    if (!/^[a-f0-9-]{36}$/.test(job.id) || job.task !== task || !Number.isSafeInteger(job.expiry) ||
        job.expiry <= Date.now() || job.expiry > Date.now()+330000) return;
    if (job.type === 'publish') {
      if (!/^[a-f0-9]{64}$/.test(job.previousHash) || typeof job.text !== 'string' ||
          job.text.length > 8192 || createHash('sha256').update(job.text.replace(/\n$/, '')).digest('hex') !== job.hash) return;
      const claimed = path+'.arm';
      renameSync(join(home,'armed.json'),claimed);
      const go = JSON.parse(readFileSync(claimed,'utf8'));
      if (go.id !== job.id || go.digest !== createHash('sha256').update(JSON.stringify(job)).digest('hex')) return;
      if (job.branch !== 'main' || job.private !== true || job.repository !== 'Amitdvl/agent-os' || !allowed(job)) return;
      writeFileSync(join(home,job.id+'.spent'),go.digest,{flag:'wx'});
    } else if (job.type !== 'inspect') return;
    sent = job.id;
    current = job;
    const {decisionPath,clearance,...browserJob} = job;
    send(browserJob);
  }
}
function accept(m) {
  if (!connected && m.type === 'hello' && [task,task+'?hostId=local'].includes(m.url)) {
    connected = true;
    record('connected');
    tick();
    return;
  }
  if (connected && !ready && m.type === 'ready' && m.protocol === 5) {
    ready = true;
    record('ready',{protocol:5});
    tick();
    return;
  }
  if (!connected || !sent || m.id !== sent) process.exit(3);
  if (m.type === 'authorize' && current?.type === 'publish' && ['edit','save','apply','update'].includes(m.phase)) {
    send({type:'permission',id:sent,phase:m.phase,ok:allowed(current)});
    return;
  }
  const id = sent;
  sent = null;
  let result;
  if (m.type === 'editor' && /^[a-f0-9]{64}$/.test(m.hash) && Number.isSafeInteger(m.lines) && m.lines > 0) {
    result = {status:'editor-read',hash:m.hash,lines:m.lines,ready:m.ready===true,published:m.published===true};
  } else if (m.type === 'unavailable') result = {status:'editor-unavailable',
    reason:/^[a-z -]{1,32}$/.test(m.reason) ? m.reason : 'unknown'};
  else process.exit(3);
  writeFileSync(join(home,id+'.result'),JSON.stringify({id,...result}),{flag:'wx'});
  record(result.status,{id});
}
process.stdin.on('data',chunk => {
  buffer = Buffer.concat([buffer,chunk]);
  while (buffer.length >= 4) {
    const n = buffer.readUInt32LE();
    if (!n || n > 2048) process.exit(4);
    if (buffer.length < n+4) return;
    accept(JSON.parse(buffer.subarray(4,n+4).toString()));
    buffer = buffer.subarray(n+4);
  }
});
setInterval(tick,3000).unref();
process.stdin.on('end',()=>process.exit(0));

import {randomUUID, createHash} from 'node:crypto';
import {readFile, writeFile, link, unlink, rename} from 'node:fs/promises';
import {join, isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export async function requestEditor(config, plan) {
  const {bridge,editUrl} = config;
  if (!isAbsolute(bridge)) throw Error('Missing private bridge');
  const {task} = JSON.parse(await readFile(join(bridge,'binding.json'),'utf8'));
  if (task !== editUrl.split('?')[0]) throw Error('Wrong task binding');
  const id = randomUUID();
  const expiry = Math.min(plan?.expires ?? Infinity, Date.now()+(plan ? 320000 : 150000));
  if (!Number.isSafeInteger(expiry) || expiry < Date.now()+(plan ? 310000 : 30000)) throw Error('Clearance expires too soon');
  const job = {...plan, type:plan ? 'publish':'inspect', id, task, expiry};
  const data = JSON.stringify(job);
  const pending = join(bridge,id+'.pending');
  await writeFile(pending,data,{flag:'wx',mode:0o600});
  if (plan) await writeFile(join(bridge,'armed.json'),JSON.stringify({
    id,digest:createHash('sha256').update(data).digest('hex')
  }),{flag:'wx',mode:0o600});
  try {
    await link(pending,join(bridge,'job.json'));
  } catch (error) {
    // While holding the publisher lock, retain the unpublished request and its exact arm.
    const arm = join(bridge,'armed.json');
    if (plan && JSON.parse(await readFile(arm,'utf8')).id === id)
      await rename(arm, pending+'.arm');
    throw error;
  }
  await unlink(pending);
  while (Date.now() < job.expiry+15000) {
    await delay(500);
    let result;
    try { result = JSON.parse(await readFile(join(bridge,id+'.result'),'utf8')); }
    catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    if (result.id !== id || result.status !== 'editor-read' || result.published !== !!plan ||
        !/^[a-f0-9]{64}$/.test(result.hash) || (plan && result.hash !== plan.hash))
      throw Error('Browser readback incomplete: '+(result.reason ?? 'unconfirmed'));
    return result;
  }
  throw Error('No timely browser receipt. Reconcile before retrying.');
}

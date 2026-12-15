import { randomUUID } from 'node:crypto';

const legacyTarget = /^(agent-os:launcher$|codex:instructions$|codex:(?:skill|skill-link|command|command-link):|claude-code:(?:skill|skill-link|command|command-link):|claude-code:instructions$)/;
const nativeTarget = /^(?:agent-os:launcher$|(?:codex|claude-code):(?:instructions$|context-rule$|(?:skill|skill-link|command|command-link|topic|tool-link):)|local-tools:(?:registry$|(?:tool|routing|agent-metadata):))/;

export function allowedPlan(plan, targets, limit, mode) {
  if (mode !== undefined && mode !== 'verified-main') return false;
  if (!Number.isSafeInteger(limit) || limit < 1 || plan.conflicts !== 0 || plan.retainedDrift?.length ||
      !/^[a-f0-9]{64}$/.test(plan.planDigest) || !Array.isArray(plan.operations) ||
      !targets.length || targets.length !== plan.operations.length) return false;
  const expected = new Map(targets.map(t => [t.id, t.path]));
  if (expected.size !== targets.length) return false;
  let writes = 0;
  for (const op of plan.operations) {
    if (!expected.has(op.id) || expected.get(op.id) !== op.path || !expected.delete(op.id)) return false;
    if (op.status === 'unchanged') continue;
    // Guide topics and local tool contracts can follow the native release.
    // Private allow rules and unknown operation kinds never gain write access;
    // the exact enrollment map also blocks additions, relocation and removal.
    if (op.status !== 'update' || !(mode === 'verified-main' ? nativeTarget : legacyTarget).test(op.id)) return false;
    writes++;
  }
  return !expected.size && writes > 0 && writes <= limit;
}

// The pending record outlives the polling process. Never start another
// transaction while a rollback or its readback remains unresolved.
export async function tick(io, state, policy) {
  async function restore(job) {
    await io.recover(job);
    await io.verify(job.previous);
    state.quarantine[job.revision] = job.id;
    state.pending = null;
    await io.save(state);
    return 'restored';
  }
  if (state.pending) return restore(state.pending);
  if (io.stopped()) {
    await io.current();
    return 'paused';
  }
  const revision = await io.head();
  const previous = await io.current();
  if (io.stopped()) return 'paused';
  if (state.expected && previous !== state.expected) throw Error('baseline changed, review enrollment');
  if (revision === previous) return 'current';
  if (state.quarantine[revision]) return 'quarantined';
  const candidate = await io.stage(revision);
  const evidence = await io.authorize(candidate, previous);
  const plan = await io.preview(candidate, evidence.url);
  if (!allowedPlan(plan, policy.targets, policy.limit, policy.policy?.mode)) throw Error('outside enrollment');
  const job = { id: randomUUID(), previousRoot:io.liveRoot(), previous, revision, digest:plan.planDigest };
  const fresh = await io.authorize(candidate, previous);
  if (fresh.url !== evidence.url || fresh.attempt !== evidence.attempt ||
      await io.freshHead() !== revision || await io.current() !== previous || io.stopped()) return 'stale';
  state.pending = job;
  await io.save(state);
  try {
    await io.apply(candidate, job, evidence.url);
    await io.verify(revision);
  } catch {
    return restore(job);
  }
  state.pending = null;
  state.expected = revision;
  await io.save(state);
  return 'promoted';
}

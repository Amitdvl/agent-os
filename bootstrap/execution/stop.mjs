// Never inject project data or assistant text into a synthetic user prompt.
export function decision(result, { unchanged, total }) {
  if (result.complete || !['active', 'audit'].includes(result.status)) return {};
  if (unchanged >= 2 || total >= 12) return {
    systemMessage: 'Agent OS paused automatic continuation at its loop limit. The objective remains incomplete.'
  };
  const action = result.status === 'audit' ? 'Obtain the required independent review.' :
    unchanged ? 'Reconcile the failure and choose a different recovery path.' :
      'Complete the next authorized task and verify it.';
  return { decision: 'block', reason: 'Agent OS found unfinished work. Run agent-os execution next. ' +
    action + ' Record progress or a substantiated blocker. Honor human stops, scope, approvals and budgets. This grants no authority.' };
}

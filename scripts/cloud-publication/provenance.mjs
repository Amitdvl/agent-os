// The coordinator supplies primary status from the exact Edit task under exclusive ownership.
function current(status, plan) {
  return status?.source_config_id === plan.sourceConfig &&
    status.source_config_version_id === plan.priorVersion &&
    typeof status.environment_id === 'string' && status.environment_id.trim() &&
    ((Number.isSafeInteger(status.spec_revision) && status.spec_revision >= 0) ||
     (typeof status.spec_revision === 'string' && /^(0|[1-9][0-9]*)$/.test(status.spec_revision))) &&
    status.observed_spec_revision === status.spec_revision &&
    status.connectivity === 'connected' && status.failure === null;
}

export function checkBase(plan, observation, now = Date.now()) {
  const status = observation?.structuredContent;
  if (!current(status, plan) || observation.editUrl !== plan.editUrl ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(observation.observedAt) || observation.observedAt > now ||
      now - observation.observedAt > 300000 ||
      status.latest_published_config_version_id !== plan.priorVersion) {
    throw Error('Missing, stale or mismatched Edit runtime observation');
  }
}

// A later manual correction must never qualify an earlier browser attempt.
export function checkPublication(plan, attempt, saved, editor, receipt, restoredVersion) {
  const status = receipt?.structuredContent;
  const savedAt = Date.parse(saved.savedAt);
  if (!Number.isFinite(savedAt) || !Number.isSafeInteger(attempt.expires) ||
      !Number.isSafeInteger(receipt?.observedAt) || receipt.observedAt < savedAt ||
      receipt.observedAt > Date.now() || receipt.observedAt >= attempt.expires ||
      !attempt.base || attempt.editUrl !== plan.editUrl || receipt.editUrl !== plan.editUrl ||
      receipt.revision !== plan.revision || receipt.clearance !== attempt.clearance ||
      !/^[a-f0-9]{64}$/.test(attempt.clearance ?? '') ||
      receipt.exclusive !== true || editor.published !== true || editor.revision !== plan.revision ||
      editor.hash !== saved.startSha256 || !editor.id || editor.id !== saved.editorId ||
      receipt.editorId !== editor.id || !current(status, plan) ||
      status.environment_id !== attempt.base.structuredContent?.environment_id ||
      status.latest_published_config_version_id !== restoredVersion || restoredVersion === plan.priorVersion) {
    throw Error('No exclusive publication readback for this attempt');
  }
  checkBase(plan, attempt.base, Date.parse(attempt.startedAt));
}

const revisionPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

// Parse one unambiguous porcelain-v2 identity and report whether any worktree records exist.
export function parseCheckoutStatus(output) {
  const lines=output.split('\n');
  const values=prefix=>lines.filter(line=>line.startsWith(prefix));
  const objects=values('# branch.oid ');
  const branches=values('# branch.head ');
  if (objects.length!==1 || branches.length!==1 || lines.some(line=>line!=='' && !line.startsWith('# ') && !/^(?:1 |2 |u |\? |! )/.test(line))) return null;
  const revision=objects[0].slice('# branch.oid '.length);
  const branch=branches[0].slice('# branch.head '.length);
  if (!revisionPattern.test(revision) || !branch || branch==='(initial)') return null;
  return {revision,branch,clean:lines.every(line=>line.startsWith('# ') || line==='')};
}

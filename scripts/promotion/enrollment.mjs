// Enrollment is explicit. Reading an old config never widens its authority.
export function enrollmentMode(args) {
  const flags = args.filter(arg => arg === '--verified-main');
  if (flags.length > 1 || args.some(arg => arg.startsWith('--verified-main='))) {
    throw Error('use --verified-main at most once, without a value');
  }
  return { mode: flags.length ? 'verified-main' : undefined,
    auditArgs: args.filter(arg => arg !== '--verified-main') };
}

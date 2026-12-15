import { projectLocation, query, views } from './query.mjs';
import { checkpoint } from './checkpoint.mjs';

const evidenceHelp = {
  capture: '--store DIR --cwd PROJECT --scope ID --input PATH [--input PATH ...] -- PROGRAM ARGS...  (Capture and drilldown)',
  accept: '--store DIR --manifest GATES.json  (Acceptance gates)',
  inspect: '--store DIR --id RECEIPT [--stream primary|stdout|stderr --from-line N --lines N | --gate ID --case NAME]  (Capture and drilldown)',
  reuse: '--store DIR --id RECEIPT  (Reuse, historical state and reconciliation)',
  reconcile: '--store DIR --id RECEIPT  (Reuse, historical state and reconciliation)',
  search: '--store DIR --cwd PROJECT --path PATH [--path PATH ...] --query LITERAL  (Scoped searches)',
  preflight: '--store DIR --manifest CHECKS.json  (Scoped preconditions and failures)',
  action: '--store DIR --manifest ACTION.json [--execute]  (Guarded actions)',
};

const optionKeys = new Map([['--thread-id', 'threadId'], ['--turn-id', 'turnId'], ['--failure-offset', 'failureOffset']]);

function flags(args) {
  const out = Object.create(null);
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    if (!name.startsWith('--') || i + 1 >= args.length) throw new Error('Expected --option value');
    const key = optionKeys.get(name) ?? name.slice(2);
    if (name === '--field') (out.fields ??= []).push(args[i + 1]);
    else if (Object.hasOwn(out, key)) throw new Error('Duplicate option ' + name);
    else if (name === '--failure-offset') {
      if (!/^\d+$/.test(args[i + 1])) throw new Error('Expected a nonnegative integer failure offset');
      out[key] = Number(args[i + 1]);
    } else out[key] = args[i + 1];
  }
  return out;
}

export async function context(args) {
  const [cmd, ...rest] = args;
  const topic = cmd === 'help' && rest.length === 1 ? rest[0] : rest.length === 1 && rest[0] === '--help' ? cmd : null;
  if (topic && Object.hasOwn(evidenceHelp, topic)) {
    console.log('agent-os context ' + topic + ' ' + evidenceHelp[topic] + '\nFull contract: docs/context-evidence.md');
    return 0;
  }
  if (!cmd || ['help','--help','-h'].includes(cmd)) {
    console.log([
      'agent-os guide [WORDS...] | --topics | --topic ID | --read POLICY (portable capabilities and instructions)',
      'agent-os context project [--root DIR] [--route NAME]',
      'agent-os context file|lines --path FILE [--offset BYTE | --from LINE] [--limit N] [--at SNAPSHOT] (file: 4–8192 bytes; lines: 1–200)',
      'agent-os context json --path FILE [--pointer /array --key /id --id JSON] [--field /name ...]',
      'agent-os context git [--mode files|status|changes] [--path PATH] [--base COMMIT] [--offset N --limit N --at DIGEST]',
      'agent-os context worker --path RESPONSE [--after CURSOR | --failure-offset N [--at CURSOR]] [--thread-id ID] [--turn-id ID]',
      'agent-os context capture|accept|inspect|reuse|reconcile|search|preflight|action ... (see docs/context-evidence.md)',
      'agent-os context checkpoint show|save --store DIR --id ID [--after N] [--input FILE]',
      'agent-os context serve --root DIR (read-only stdio MCP)',
      'agent-os context trials | evaluate --input FILE',
      'agent-os context profile --sessions DIR [--archive DIR] --from UTC --until UTC [--detail] [--ledger FILE]',
    ].join('\n'));
    return 0;
  }
  if (views.includes(cmd)) {
    const supplied = flags(rest);
    const location = cmd === 'project' && supplied.root === undefined ? await projectLocation(process.cwd()) : {root:process.cwd()};
    const {root, ...options} = {...location, ...supplied};
    const result = await query(root, cmd, options);
    if (cmd === 'project' && location.path) result.projectRoot = root;
    console.log(JSON.stringify(result));
  } else if (cmd === 'profile') {
    const { profileCommand } = await import('../../scripts/codex-profile.mjs');
    console.log(JSON.stringify(await profileCommand(rest)));
  } else if (cmd === 'serve') {
    const opts = flags(rest);
    if (Object.keys(opts).some(k => k !== 'root')) throw new Error('serve accepts only --root');
    await (await import('./server.mjs')).serve(opts.root);
  } else if (cmd === 'checkpoint') {
    const [mode, ...options] = rest;
    console.log(JSON.stringify(await checkpoint(mode, flags(options))));
  } else if (cmd === 'evaluate') {
    const opts = flags(rest);
    if (Object.keys(opts).length !== 1 || !opts.input) throw new Error('Use evaluate --input FILE');
    const { readFile } = await import('node:fs/promises');
    const { evaluate } = await import('../../scripts/context-evaluation.mjs');
    console.log(JSON.stringify(evaluate(JSON.parse(await readFile(opts.input, 'utf8')))));
  } else if (cmd === 'trials') {
    if (rest.length) throw new Error('trials takes no options');
    const { runTrials } = await import('../../scripts/context-trials.mjs');
    console.log(JSON.stringify(await runTrials()));
  } else if (Object.hasOwn(evidenceHelp, cmd)) {
    return (await import('./evidence/index.mjs')).runEvidence(args);
  } else throw new Error('Unknown context command');
  return 0;
}

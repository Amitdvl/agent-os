import { parseArgs } from "node:util";
import { policyViews, readPolicy } from "./guide-policy.mjs";

const help = `Agent OS guide · portable source, read-only
  agent-os guide [WORDS...] [--kind KIND] [--limit 1..100] [--offset N] [--json]
  agent-os guide --read POLICY
  agent-os guide --brief
  agent-os guide --topic ID
  agent-os guide --topics

Search by task, name or invocation. Quote dollar-prefixed invocations in your shell.
Use --json for full records. Use status --catalog --json for installed state.
The brief and topics cover strict-portable. Host contracts take precedence.
Search matches portable vocabulary and intent; a match grants no authority.`;

function number(raw, name, min, max) {
  if (!/^(0|[1-9]\d*)$/.test(raw) || !Number.isSafeInteger(Number(raw)) || +raw < min || +raw > max) {
    throw new Error(`Invalid guide --${name}. See guide --help.`);
  }
  return Number(raw);
}

function options(args) {
  const spec = Object.fromEntries(["kind", "limit", "offset", "read", "topic"].map(key => [key, { type: "string" }]));
  for (const key of ["json", "help", "brief", "topics"]) spec[key] = { type: "boolean" };
  const { values, positionals, tokens } = parseArgs({ args, options: spec, allowPositionals: true, tokens: true });
  const flags = tokens.filter(token => token.kind === "option");
  if (flags.length !== Object.keys(values).length) throw new Error("Duplicate guide option");
  if (["help", "brief", "topics", "topic", "read"].some(key => Object.hasOwn(values, key))
      && (flags.length !== 1 || positionals.length)) throw new Error("Use a single guide view without search arguments");
  return { values, query: positionals.join(" ").trim() };
}

export async function guide(root, bundle, args) {
  const { values, query } = options(args);
  if (values.help) return help;
  if (values.read !== undefined) return (await readPolicy(root, bundle, values.read)).trimEnd();
  if (values.brief || values.topics || values.topic !== undefined) {
    const { brief, topics } = await policyViews(root, bundle);
    if (values.brief) return brief;
    if (values.topics) return [...topics].map(([id, topic]) => `${id}  ${topic.when}`).join("\n");
    if (!topics.has(values.topic)) throw new Error("Unknown guide topic. See guide --topics.");
    return topics.get(values.topic).text;
  }
  const limit = number(values.limit ?? "8", "limit", 1, 100);
  const offset = number(values.offset ?? "0", "offset", 0, Number.MAX_SAFE_INTEGER);
  const { buildIndex, searchIndex } = await import("./guide-index.mjs");
  const rows = await buildIndex(root, bundle);
  const kinds = [...new Set(rows.map(row => row.kind))].sort();
  if (values.kind !== undefined && !kinds.includes(values.kind)) {
    throw new Error(`Unknown guide kind. Choose ${kinds.join(", ")}.`);
  }
  const selected = values.kind ? rows.filter(row => row.kind === values.kind) : rows;
  // A skill can be a workflow and expose a command. Show the highest ranked
  // representation once in task searches, keeping full enumeration available.
  const seen = new Set();
  const matches = query ? searchIndex(selected, query).filter(row => {
    if (values.kind) return true;
    const key = (row.targetKind || row.kind) + ":" + row.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }) : selected;
  const results = matches.slice(offset, offset + limit);
  const total = matches.length;
  const next = offset + results.length < total ? offset + results.length : null;
  if (values.json) return JSON.stringify({ total, offset, next, kinds, results });
  if (!args.length) {
    return [
      "Agent OS · portable source",
      ...kinds.map(kind => `  ${kind.padEnd(12)} ${rows.filter(row => row.kind === kind).length}`),
      "",
      "Find a task       agent-os guide WhatsApp archive",
      "Inspect an owner  agent-os guide --kind tool wacrawl --limit 1",
      "Read policy       agent-os guide --read freshness",
      "Choose a topic    agent-os guide --topics",
      "Check this host   agent-os status --catalog --json",
    ].join("\n");
  }
  const lines = [`Portable source · ${results.length} of ${total} results · check installed state with agent-os status --catalog --json`];
  if (!query && !values.kind) lines.push(`Kinds: ${kinds.join(", ")}. Try guide --topics or guide --help.`);
  for (const row of results) {
    lines.push("", `${row.kind}  ${row.id}${row.invocation ? "  " + row.invocation : ""} — ${row.description}`, `  Source  ${row.source}`);
    if (row.contract) lines.push(`  Skill   ${row.contract}`);
    if (row.routing) lines.push(`  Route   ${row.routing}`);
    if (row.kind === "policy") lines.push(`  Read    agent-os guide --read ${row.id}`);
    if (row.kind === "topic") lines.push(`  Read    agent-os guide --topic ${row.id}`);
    if (row.id === query.replace(/^[$/]/, "") || total === 1 || limit === 1) {
      if (row.safety) lines.push(`  Safety  ${row.safety}`);
      if (row.freshness) lines.push(`  Sync    ${row.freshness}`);
      lines.push(`  Edit    ${row.edit.join(", ")}`, `  ${row.maintenance}`, `  Check   ${row.verification.join(" · ")}`);
    }
  }
  if (!results.length) lines.push("No matches on this page. Try fewer words, remove filters or list the entire kind. Check guide --topics for duties. A miss does not establish absence or permission.");
  if (next !== null) lines.push("", `Continue with --offset ${next}`);
  return lines.join("\n");
}

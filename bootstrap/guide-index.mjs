import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const CHECKS = ["npm run validate", "npm test", "git diff --check"];
const MANIFESTS = ["tools", "skills", "commands", "policies", "packs", "profiles"];
const KIND_ORDER = ["tool", "skill", "command", "workflow", "pack", "policy", "topic", "profile", "guide", "automation", "hook"];
const MAINTENANCE = {
  tool: "Update the tool manifest, rendered contract and routing together. Preserve vault requirement names and safe defaults. Refresh and verify the Awareness HUD entry for any skill or command change and run the configured owner twin audit.",
  skill: "Edit the skill package and its manifest entry. Update and verify its Awareness HUD command entry, mirror portable behavior and run the configured owner twin audit.",
  command: "Edit the command source and owning manifest. Update and verify its Awareness HUD command entry, mirror portable behavior and run the configured owner twin audit.",
  policy: "Edit the policy source and manifest. Check affected profiles and selected host templates, validate rendered instructions and run the configured owner twin audit.",
  pack: "Update pack membership and description in the manifest. Check referenced capability IDs, affected profiles and platform exclusions before previewing deployment.",
  profile: "Update profile selection in the manifest. Review packs, policy order and host compatibility, then preview the selected installation without applying it.",
  workflow: "Update the repository route, its instructions and declared checks together. Keep input scope explicit and verify the route through agent-os context project.",
  guide: "Edit this documentation source and verify its examples and links against current manifests and CLI behavior. Keep host-specific state outside the repository.",
  automation: "Edit the paused automation template and retain configurable account, path and schedule placeholders. Verify the prompt and safety boundaries without creating a live schedule.",
  hook: "Edit the hook template and its setup documentation together. Verify supported behavior and safe failure handling before any separately authorized host installation.",
};

function plain(value) {
  return String(value ?? "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_]/g, "").replace(/\s+/g, " ").trim();
}

function descriptionFrom(text) {
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  const description = frontmatter?.match(/^description:\s*(.*)(?:\r?\n((?:[ \t]+[^\r\n]*(?:\r?\n|$))*))?/m);
  if (description) {
    const first = description[1].trim();
    return plain((/^[>|][-+]?\s*$/.test(first) ? description[2] : first)
      ?.replace(/^["']|["']$/g, ""));
  }
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  const paragraph = body.split(/\r?\n\s*\r?\n/).map((part) => part.trim())
    .find((part) => part && !/^(?:#|```|\|)/.test(part));
  return plain(paragraph || body.match(/^#\s+(.+)$/m)?.[1] || "");
}

function summary(value) {
  const text = plain(value);
  if (text.length <= 360) return text;
  const sentence = text.slice(0, 360).match(/^([\s\S]*[.!?])\s/);
  return sentence ? sentence[1] : `${text.slice(0, 357).replace(/\s+\S*$/, "")}…`;
}

/** Build a repository catalogue, never an inventory of the current host. */
export async function buildIndex(root, bundle) {
  const repository = await realpath(resolve(root));
  const cache = new Map();
  // Both lexical and resolved containment matter: a repository link must not
  // turn this read-only guide into a way to inspect host files.
  async function sourceFile(path) {
    if (typeof path !== "string" || !path || isAbsolute(path) || path.includes("\\")) return null;
    const normalized = path.split("#", 1)[0];
    const absolute = resolve(repository, normalized);
    const local = relative(repository, absolute);
    if (!local || local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) return null;
    try {
      const canonical = await realpath(absolute);
      const within = relative(repository, canonical);
      if (within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within) || !(await stat(canonical)).isFile()) return null;
      return local.split(sep).join("/");
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return null;
      throw error;
    }
  }
  async function read(path) {
    const safe = await sourceFile(path);
    if (!safe) return "";
    if (!cache.has(safe)) cache.set(safe, readFile(resolve(repository, safe), "utf8"));
    return cache.get(safe);
  }
  async function children(path) {
    const directory = resolve(repository, path);
    try {
      const canonical = await realpath(directory);
      const within = relative(repository, canonical);
      if (within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) return [];
      return (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return [];
      throw error;
    }
  }
  const catalogs = {};
  for (const name of MANIFESTS) {
    catalogs[name] = bundle?.[name]?.[name] ??
      JSON.parse(await read(`manifest/${name}.json`) || "{}")[name] ?? [];
  }
  const packsFor = (kind, id) => catalogs.packs.filter((pack) =>
    [...(pack[`${kind}s`] || []), ...(kind === "command" ? pack.optionalCommands || [] : []),
      ...(kind === "tool" ? pack.optionalTools || [] : [])].includes(id))
    .map((pack) => pack.id);
  const rows = [];
  async function add(kind, item, source, extra = {}) {
    const file = await sourceFile(source);
    if (!file) return null;
    const text = await read(file);
    const description = summary(item.description || item.purpose || descriptionFrom(text) || item.id);
    const edit = [...new Set([file, ...(extra.edit || [])])];
    const row = {
      kind, id: item.id, description, source: file, status: "portable",
      packs: item.packs || packsFor(kind, item.id),
      maintenance: MAINTENANCE[extra.targetKind || kind] || MAINTENANCE[kind],
      verification: [...CHECKS],
      ...(item.disposition ? { disposition: item.disposition } : {}),
      ...(item.platforms ? { platforms: item.platforms } : {}),
      ...extra, edit,
    };
    // Search material may include whole source documents. Keep it available to
    // searchIndex without duplicating those documents in CLI JSON responses.
    Object.defineProperty(row, "searchText", { value: plain(`${description} ${text}`), writable: true, enumerable: false });
    rows.push(row);
    return row;
  }
  for (const tool of catalogs.tools) {
    const routing = await sourceFile(`templates/local-tools/${tool.id}/routing.md`);
    const row = await add("tool", tool, "manifest/tools.json", {
      contract: `agent-os render-tool ${tool.id}`,
      binary: tool.binary, safety: tool.safety, freshness: tool.freshness,
      ...(tool.command?.invocation ? { invocation: tool.command.invocation } : {}),
      ...(routing ? { routing } : {}),
      edit: ["bootstrap/cli.mjs", "manifest/sources.json", ...(routing ? [routing] : [])],
    });
    // Avoid making every tool match every other tool in the shared manifest.
    if (row) row.searchText = plain(`${JSON.stringify(tool)} ${routing ? await read(routing) : ""}`);
    if (tool.command) {
      const command = await add("command", { ...tool, purpose: tool.command.purpose }, "manifest/tools.json", {
        invocation: tool.command.invocation, targetKind: "tool", contract: row.contract, safety: tool.safety, freshness: tool.freshness, packs: tool.packs || packsFor("tool", tool.id),
        ...(routing ? { routing } : {}), edit: row?.edit || [],
      });
      if (command) command.searchText = row.searchText;
    }
  }
  for (const skill of catalogs.skills) {
    if (!skill.path) continue;
    const row = await add("skill", skill, skill.path, {
      ...(skill.command?.invocation ? { invocation: skill.command.invocation } : {}),
      edit: ["manifest/skills.json"],
    });
    if (!row) continue;
    if (skill.command) await add("command", { ...skill, purpose: skill.command.purpose }, skill.path, {
      invocation: skill.command.invocation, targetKind: "skill", packs: row.packs, edit: row.edit,
    });
    if (/workflow/.test(skill.disposition || "")) await add("workflow", skill, skill.path, {
      targetKind: "skill", invocation: skill.command?.invocation, packs: row.packs, edit: row.edit,
    });
  }
  for (const command of catalogs.commands) {
    if (!command.path) continue;
    await add("command", command, command.path, {
      invocation: command.invocation || `/${command.id}`, edit: ["manifest/commands.json"],
    });
  }
  for (const policy of catalogs.policies) {
    if (policy.path) await add("policy", policy, policy.path, { edit: ["manifest/policies.json"] });
  }
  const topics = bundle?.policies?.topics ?? JSON.parse(await read("manifest/policies.json")).topics;
  for (const topic of topics) {
    const edit = Object.keys(topic.selectors).map(id => catalogs.policies.find(row => row.id === id).path);
    const row = await add("topic", { id: topic.id, description: topic.when }, "manifest/policies.json", {
      invocation: `agent-os guide --topic ${topic.id}`, edit, maintenance: "Edit rules in their policy files. Adjust the topic selectors only when routing changes. Verify both views and run the configured owner twin audit.",
      verification: [...CHECKS, "node scripts/guide-trials.mjs"],
    });
    if (row) row.searchText = plain(topic.when);
  }
  for (const pack of catalogs.packs) {
    for (const kind of ["pack", "workflow"]) {
      const row = await add(kind, pack, "manifest/packs.json", {
        packs: [pack.id], ...(kind === "workflow" ? { targetKind: "pack" } : {}),
        tools: [...(pack.tools || []), ...(pack.optionalTools || [])], optionalTools: pack.optionalTools || [], skills: pack.skills || [],
        commands: [...(pack.commands || []), ...(pack.optionalCommands || [])],
      });
      if (row) row.searchText = plain(JSON.stringify(pack));
    }
  }
  for (const profile of catalogs.profiles) {
    const row = await add("profile", profile, "manifest/profiles.json", { policies: profile.policies || [] });
    if (row) row.searchText = plain(JSON.stringify(profile));
  }
  const routes = JSON.parse(await read(".agent-context.json") || "{}").routes || {};
  for (const [id, route] of Object.entries(routes)) {
    const instructions = [];
    for (const path of route.instructions || []) {
      const file = await sourceFile(path);
      if (file) instructions.push(file);
    }
    const text = await Promise.all(instructions.filter(file => file !== "docs/capabilities.md").map(read));
    const row = await add("workflow", { id, description: route.rules?.[0] || text.map(descriptionFrom).filter(Boolean).join(" ") || `Repository ${id} workflow.` }, ".agent-context.json", {
      targetKind: "route", invocation: `agent-os context project --route ${id}`,
      instructions, commands: route.commands || [], rules: route.rules || [], edit: instructions.filter(file => file !== "docs/capabilities.md"),
      verification: route.commands?.length ? route.commands : [...CHECKS],
    });
    if (row) row.searchText = plain(`${id} ${JSON.stringify(route)} ${text.join(" ")}`);
  }
  for (const entry of await children("docs")) {
    if (entry.isFile() && entry.name.endsWith(".md") && entry.name !== "capabilities.md") await add("guide", { id: entry.name.slice(0, -3) }, `docs/${entry.name}`);
  }
  for (const entry of await children("templates/automations")) {
    if (!entry.isDirectory()) continue;
    const source = `templates/automations/${entry.name}/automation.toml`;
    const text = await read(source);
    const name = text.match(/^name\s*=\s*"([^"\r\n]+)"/m)?.[1];
    await add("automation", { id: entry.name, description: name || entry.name }, source, { activation: "template-only; not scheduled", edit: [] });
  }
  for (const entry of await children("templates/hooks")) {
    if (!entry.isDirectory()) continue;
    const directory = `templates/hooks/${entry.name}`;
    const files = await children(directory);
    const source = files.find((file) => file.name === "README.md") || files.find((file) => file.isFile() && /\.(?:mjs|py|sh)$/.test(file.name));
    if (source) await add("hook", {
      id: entry.name,
      ...(source.name === "README.md" ? {} : { description: `${entry.name.replace(/-/g, " ")} hook template. Review its source before configuring it on a host.` }),
    }, `${directory}/${source.name}`, { activation: "template-only; not installed" });
  }
  return rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
}

function normalized(value) {
  return plain(value).toLocaleLowerCase("en-US").replace(/[\u2018\u2019\u201c\u201d"']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Rank all matching catalogue entries; callers may filter kinds or limit output. */
export function searchIndex(rows, query) {
  const needle = normalized(query);
  if (!needle) return [...rows];
  const tokens = [...new Set(needle.split(" "))];
  const ranked = [];
  for (const row of rows) {
    const id = normalized(row.id);
    const invocation = normalized(row.invocation);
    const description = normalized(row.description);
    const primary = normalized(`${row.id} ${row.invocation || ""} ${row.description} ${row.binary || ""}`);
    const body = normalized(`${row.searchText || ""} ${(row.packs || []).join(" ")} ${row.source} ${row.kind}`);
    const haystack = `${primary} ${body}`;
    if (!tokens.every((token) => haystack.includes(token))) continue;
    let score = id === needle ? 10000 : invocation && invocation === needle ? 9500 : 0;
    if (id.startsWith(needle)) score += 1000;
    if (description.includes(needle)) score += 600;
    if (primary.includes(needle)) score += 300;
    // A worked example in a manual must not outrank a capability whose
    // description contains the entire query in a different word order.
    if (tokens.every(token => primary.includes(token))) score += 250;
    if (body.includes(needle)) score += 20;
    score += tokens.filter((token) => primary.includes(token)).length * 30;
    if (/^[\s`]*[$/]/.test(String(query)) && row.kind === "command" && invocation === needle) score += 1500;
    ranked.push({ row, score });
  }
  return ranked.sort((a, b) => b.score - a.score || KIND_ORDER.indexOf(a.row.kind) - KIND_ORDER.indexOf(b.row.kind)
    || a.row.id.localeCompare(b.row.id)).map(({ row }) => row);
}

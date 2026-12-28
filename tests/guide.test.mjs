import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { policyViews } from "../bootstrap/guide-policy.mjs";
import { textLF } from "./portable-test-support.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = path => readFileSync(join(root, path), "utf8");
const manifest = name => JSON.parse(read(`manifest/${name}.json`))[name];
const policies = manifest("policies");
const home = mkdtempSync(join(tmpdir(), "guide-home-"));
const marker = "syntheticGuideFixture1175";
const instructions = join(home, "AGENTS.md");
writeFileSync(instructions, marker);
after(() => {
  try {
    assert.deepEqual(readdirSync(home), ["AGENTS.md"]);
    assert.equal(readFileSync(instructions, "utf8"), marker);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

function run(...args) {
  const result = spawnSync(process.execPath, [join(root, "bootstrap", "cli.mjs"), "guide", ...args], {
    cwd: home, env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8",
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.ok(!(result.stdout + result.stderr).includes(marker), "guide disclosed local instructions");
  return result;
}

function guide(...args) {
  const { status, stdout, stderr } = run(...args);
  assert.equal(status, 0, stderr);
  assert.ok(!stdout.includes(home) && !stdout.includes(root), "guide exposed a machine-specific path");
  return stdout;
}

const search = (...args) => JSON.parse(guide(...args, "--json"));

test("guide pages enumerate portable manifest entries exactly once, including optional packages", () => {
  const { total, results, next } = search();
  assert.equal(results.length, 8);
  assert.equal(next, 8);
  assert.ok(Number.isSafeInteger(total) && total > results.length);
  const rows = [...results];
  for (let offset = rows.length; offset < total; offset += 100) {
    const page = search("--offset", String(offset), "--limit", "100");
    assert.equal(page.total, total);
    assert.equal(page.results.length, Math.min(total - offset, 100));
    assert.equal(page.next, offset + 100 < total ? offset + 100 : null);
    rows.push(...page.results);
  }
  assert.deepEqual(search("--offset", String(total)).results, []);
  assert.equal(new Set(rows.map(row => `${row.kind}:${row.id}`)).size, total);
  for (const row of rows) {
    assert.ok(row.source?.trim() && row.description?.trim(), `${row.kind}:${row.id} lacks provenance or description`);
    assert.equal(row.status, "portable");
    assert.ok(!("searchText" in row), "guide returned full indexed contents");
  }
  for (const [kind, entries] of Object.entries({
    policy: policies, pack: manifest("packs"), tool: manifest("tools"), profile: manifest("profiles"),
    command: [
      ...manifest("commands").filter(row => row.path),
      ...manifest("tools").filter(row => row.command),
      ...manifest("skills").filter(row => row.path && row.command),
    ],
    skill: manifest("skills").filter(row => row.path),
  })) {
    const ids = entries => entries.map(row => row.id).sort();
    assert.deepEqual(ids(rows.filter(row => row.kind === kind)), ids(entries), kind);
  }
  const inventory = JSON.parse(read("manifest/inventory-dispositions.json"));
  const templates = rows.filter(row => row.kind === "automation");
  assert.deepEqual(templates.map(row => row.source).sort(), inventory.automationTemplates.map(row => row.path).sort());
  for (const row of templates) {
    assert.match(row.activation, /template-only/);
    assert.match(read(row.source), /^status = "PAUSED"\r?$/m, row.id);
  }
  const hooks = rows.filter(row => row.kind === "hook");
  for (const hook of inventory.hooks.filter(row => row.path)) {
    assert.ok(hooks.some(row => row.source.split("/")[2] === hook.path.split("/")[2]), hook.id);
  }
  const workflows = rows.filter(row => row.kind === "workflow");
  const workflowIds = new Set(workflows.map(row => row.id));
  for (const id of [
    ...Object.keys(JSON.parse(read(".agent-context.json")).routes),
    ...manifest("packs").map(pack => pack.id),
    ...manifest("skills").filter(skill => skill.disposition.endsWith("-workflow")).map(skill => skill.id),
  ]) assert.ok(workflowIds.has(id), `missing workflow: ${id}`);
  assert.equal(search("--kind", "workflow").total, workflows.length);
});

test("guide resolves everyday requests and exact invocations before less specific matches", () => {
  for (const [query, kind, id] of [
    ["WhatsApp archive", "tool", "wacrawl"],
    ["Apple reminders", "tool", "remindctl"],
    ["Discord", "tool", "discrawl"],
    ["$cover-project", "command", "cover-project"],
    ["cover-project", "skill", "cover-project"],
    ["/trashness", "command", "trashness"],
    ["$wacli", "command", "wacli"],
    ["notion", "tool", "notion"],
    ["core", "policy", "core"],
    ["core", "pack", "core"],
  ]) {
    const filter = query === "core" || kind === "skill" ? ["--kind", kind] : [];
    const { results } = search(...query.split(" "), ...filter, "--limit", "1");
    assert.deepEqual(results.map(row => [row.kind, row.id]), [[kind, id]], query);
  }
  const tool = guide("wacrawl", "--kind", "tool", "--limit", "1");
  assert.match(tool, /templates\/local-tools\/wacrawl\/routing\.md/);
  assert.match(tool, /manifest\/tools\.json/);
  assert.match(tool, /npm run validate/);
  assert.match(tool, /status --catalog/);
  assert.match(guide("focus", "--kind", "policy"), /guide --read focus/);
  assert.deepEqual(search(marker).results, []);
});

test("guide reads full policy text by manifest ID", () => {
  for (const { id, path } of policies) {
    assert.equal(textLF(guide("--read", id)).trimEnd(), textLF(read(path)).trimEnd(), id);
  }
});

test("guide rejects invalid bounds, unsupported actions and arbitrary file reads", () => {
  for (const args of [
    ["--limit", "0"], ["--limit", "101"], ["--limit", "1.5"], ["--offset", "-1"],
    ["--kind", "bogus"], ["--apply"], ["--read"], ["--read", "../README.md"],
    ["--read", instructions], ["--read", "wacrawl"], ["--topic", "unknown"],
    ["--brief", "--read", "focus"], ["--topic", "projects", "query"], ["--limit", "5", "--limit", "7"],
  ]) {
    const { status, stderr } = run(...args);
    assert.notEqual(status, 0, args.join(" "));
    assert.match(stderr, /guide|policy|limit|offset|kind|option|topic/i);
    assert.doesNotMatch(stderr, /\n\s+at |ENOENT|TypeError|unknown command: guide/);
  }
});

test("topic configuration rejects deferring safeguards and overlapping or stale rules", async () => {
  for (const [selectors, error] of [
    [{ focus: ["*"] }, /cannot defer policy/i],
    [{ core: ["*"] }, /wildcard/i],
    [{ core: ["## Implementation test ownership"] }, /overlapping/i],
    [{ core: ["- absent clause"] }, /expected one match/i],
  ]) {
    const policies = JSON.parse(read("manifest/policies.json"));
    policies.topics.push({ id: "extra", when: "Test only", selectors });
    await assert.rejects(policyViews(root, { policies, profiles: { profiles: manifest("profiles") } }), error);
  }
});

test("startup duties, triggers and selected policy text require joint review", async () => {
  for (const [mutate, error] of [
    [row => { row.always = []; }, /startup duties/],
    [row => { row.always[0] += " Changed."; }, /Review implementation/],
    [row => { row.when += " Changed."; }, /Review implementation/],
    [row => { row.selectors.core.pop(); }, /Review implementation/],
    [row => { row.selectors.core = "bad"; }, /Invalid guide selectors/],
  ]) {
    const policies = JSON.parse(read("manifest/policies.json"));
    mutate(policies.topics.find(row => row.id === "implementation"));
    await assert.rejects(policyViews(root, { policies, profiles: { profiles: manifest("profiles") } }), error);
  }
});

test("brief keeps safeguards visible and each strict-portable rule survives in exactly one view", () => {
  const topics = {
    implementation: /trunk-finish/, maintenance: /Awareness HUD/, coordination: /eight Codex App chats/,
    projects: /project membership/, supervision: /Supervisor authority boundary/, automation: /thread heartbeat/,
    resources: /\.noindex/, evidence: /matched runs/, ui: /peekaboo/, research: /authoritative documentation/,
  };
  const brief = textLF(guide("--brief"));
  const listing = guide("--topics");
  const views = [brief];
  for (const [topic, expected] of Object.entries(topics)) {
    assert.match(brief, new RegExp(`\\b${topic}\\b`, "i"));
    assert.match(listing, new RegExp(`^${topic}\\s`, "m"));
    const detail = guide("--topic", topic);
    assert.match(detail, expected, topic);
    views.push(detail);
  }
  assert.match(brief, /guide --topic/);
  const profile = manifest("profiles").find(row => row.id === "strict-portable");
  const normalize = text => text.replace(/\s+/g, " ").trim();
  const combined = normalize(views.join("\n"));
  let originalSize = 0;
  for (const id of profile.policies) {
    const source = textLF(read(policies.find(row => row.id === id).path)).trim();
    originalSize += source.length;
    if (["focus", "external-actions", "secrets", "freshness"].includes(id)) {
      assert.ok(brief.includes(source), `missing full safeguard: ${id}`);
    }
    // Keep wrapped bullets, tables and prose paragraphs intact.
    for (const block of source.split(/\n\n+|\n(?=- )/)) {
      if (!block.trim() || block.startsWith("#")) continue;
      const rule = normalize(block);
      assert.equal(combined.split(rule).length - 1, 1, `${id}: ${rule.slice(0, 90)}`);
    }
  }
  assert.ok(brief.length < originalSize, "brief did not reduce the default instruction text");
});

test("implementation status stays visible across instructions and handoffs", async () => {
  // Compare the generated startup view with each direct instruction and the handoff reference.
  const { brief } = await policyViews(root, {
    policies: JSON.parse(read("manifest/policies.json")), profiles: { profiles: manifest("profiles") },
  });
  const rule = "When status could be unclear, distinguish proposals, implemented changes, isolated tests, " +
    "published instructions and observed live behavior. Name any blocker, the decision still needed and who owns it.";
  assert.equal(brief.split(rule).length, 2);
  for (const file of ["policies/orchestration.md", "templates/instructions/compact-coordination.md",
    "templates/instructions/windows-suite.md", "templates/instructions/cloud-start.md",
    "skills/orchestration/references/communication.md"]) {
    assert.equal(read(file).split(rule).length, 2, file);
  }
});

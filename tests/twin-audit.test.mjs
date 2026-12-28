import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, win32 } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isWithin, portablePackageFiles } from "../scripts/twin-audit.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const AUDIT = join(ROOT, "scripts", "twin-audit.mjs");

test("source containment rejects cross-volume Windows paths without requiring mounted drives", () => {
  const root = "C:\\checkout";
  assert.equal(isWithin(root, root, win32), true);
  assert.equal(isWithin("C:\\checkout\\commands\\ground\\SKILL.md", root, win32), true);
  assert.equal(isWithin("C:\\outside\\SKILL.md", root, win32), false);
  assert.equal(isWithin("C:\\checkout-sibling\\SKILL.md", root, win32), false);
  assert.equal(isWithin("D:\\outside\\SKILL.md", root, win32), false);
  assert.equal(isWithin("\\\\other-server\\share\\SKILL.md", root, win32), false);
});

function run(args, expected = 0) {
  const result = spawnSync(process.execPath, [AUDIT, ...args], { cwd: ROOT, encoding: "utf8" });
  assert.equal(result.status, expected, result.stderr || result.stdout);
  return result;
}

async function writeFixture(root, { extraSkill = false } = {}) {
  const tools = JSON.parse(await readFile(join(ROOT, "manifest", "tools.json"), "utf8")).tools.map((item) => item.id);
  const commands = JSON.parse(await readFile(join(ROOT, "manifest", "commands.json"), "utf8")).commands.filter((item) => item.path);
  const skills = JSON.parse(await readFile(join(ROOT, "manifest", "skills.json"), "utf8")).skills.filter((item) => item.path && item.disposition !== "portable-core-contract");
  const registry = join(root, "registry.yaml");
  const commandRoot = join(root, "skills");
  const goal = join(commandRoot, "goal-prompt", "SKILL.md");
  const orchestration = join(commandRoot, "orchestration", "SKILL.md");
  const instructions = join(root, "AGENTS.md");
  const registryIds = [...tools, "agent-inbox", "vox"].sort();
  const registryRoot = join(root, "registry-tools");
  const registryLinkRoot = join(root, "registry-links");
  const registryLines = [];
  await mkdir(registryLinkRoot, { recursive: true });
  for (const id of registryIds) {
    const toolRoot = join(registryRoot, id);
    await mkdir(toolRoot, { recursive: true });
    await writeFile(join(toolRoot, "SKILL.md"), `---\nname: ${id}\ndescription: fixture\n---\n`);
    await writeFile(join(toolRoot, "routing.md"), `# ${id} routing\n`);
    await symlink(toolRoot, join(registryLinkRoot, id));
    registryLines.push(`  ${id}:\n    binary: ${id}\n    skill: ${join(toolRoot, "SKILL.md")}\n    skill_symlink: ${join(registryLinkRoot, id)}`);
  }
  await writeFile(registry, `version: 1\ntools:\n${registryLines.join("\n")}\n`);
  for (const command of commands) {
    const commandPath = join(commandRoot, command.id, "SKILL.md");
    await mkdir(dirname(commandPath), { recursive: true });
    await writeFile(commandPath, await readFile(join(ROOT, command.path), "utf8"));
  }
  for (const skill of skills) {
    const skillPath = join(commandRoot, skill.id, "SKILL.md");
    await mkdir(dirname(skillPath), { recursive: true });
    await writeFile(skillPath, await readFile(join(ROOT, skill.path), "utf8"));
    for (const file of skill.requiredFiles ?? []) {
      const target = join(dirname(skillPath), file);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, await readFile(join(ROOT, dirname(skill.path), file)));
    }
  }
  const workflowSource = join(ROOT, "skills", "cover-project", "worker-workflow.md");
  await writeFile(join(commandRoot, "cover-project", "worker-workflow.md"), await readFile(workflowSource, "utf8"));
  if (extraSkill) {
    const unrelated = join(commandRoot, "no-temptation-lockin", "SKILL.md");
    await mkdir(dirname(unrelated), { recursive: true });
    await writeFile(unrelated, "---\nname: no-temptation-lockin\ndescription: private fixture\n---\n");
  }
  const policies = JSON.parse(await readFile(join(ROOT, "manifest", "policies.json"), "utf8")).policies;
  const profiles = JSON.parse(await readFile(join(ROOT, "manifest", "profiles.json"), "utf8")).profiles;
  const profile = profiles.find((item) => item.id === "strict-portable");
  const policySources = await Promise.all(profile.policies.map(async (id) => {
    const source = policies.find((item) => item.id === id);
    return (await readFile(join(ROOT, source.path), "utf8")).trim();
  }));
  await writeFile(instructions, `<!-- agent-os:start profile=strict-portable -->\n\n${policySources.join("\n\n")}\n\n<!-- agent-os:end -->\n`);
  return { registry, registryRoot, registryLinkRoot, commandRoot, goal, orchestration, instructions, commands, skills };
}

function auditArgs(fixture) {
  return ["--live-registry", fixture.registry, "--live-commands", fixture.commandRoot, "--live-goal-prompt", fixture.goal, "--live-orchestration", fixture.orchestration, "--live-instructions", fixture.instructions, "--live-skill-root", fixture.commandRoot, "--live-symlink-root", fixture.commandRoot];
}

async function selectedFixture(root) {
  const fixture = await writeFixture(root);
  const selection = {
    version: 1, id: "fixture-owner", platform: "win32", tools: ["obsidian"], commands: ["trunk-finish"],
    skills: ["agent-os", "goal-prompt", "orchestration"], hostSkills: [], hostTools: [],
    instructions: { profile: "windows-suite", path: "templates/instructions/windows-suite.md", requiredSkills: ["orchestration"] },
  };
  const keep = new Set([...selection.commands, ...selection.skills]);
  for (const item of [...fixture.commands, ...fixture.skills]) {
    if (!keep.has(item.id)) await rm(join(fixture.commandRoot, item.id), { recursive: true, force: true });
  }
  for (const skill of fixture.skills.filter((item) => keep.has(item.id) && item.includePackage)) {
    for (const file of await portablePackageFiles(dirname(join(ROOT, skill.path)))) {
      const target = join(fixture.commandRoot, skill.id, file);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, await readFile(join(ROOT, dirname(skill.path), file)));
    }
  }
  const toolRoot = join(fixture.registryRoot, "obsidian");
  await writeFile(fixture.registry, JSON.stringify({ tools: [{ id: "obsidian", skill: join(toolRoot, "SKILL.md"), skill_symlink: join(fixture.registryLinkRoot, "obsidian") }] }));
  const rendered = spawnSync(process.execPath, [join(ROOT, "bootstrap", "cli.mjs"), "render-tool", "obsidian"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(rendered.status, 0, rendered.stderr);
  await writeFile(join(toolRoot, "SKILL.md"), rendered.stdout);
  await writeFile(join(toolRoot, "routing.md"), await readFile(join(ROOT, "templates", "local-tools", "obsidian", "routing.md")));
  const body = await readFile(join(ROOT, selection.instructions.path), "utf8");
  await writeFile(fixture.instructions, `<!-- agent-os:start profile=windows-suite -->\n\n${body.trim()}\n\n<!-- agent-os:end -->\n`);
  const selectionPath = join(root, "selection.json");
  const save = () => writeFile(selectionPath, JSON.stringify(selection));
  await save();
  const args = [...auditArgs(fixture), "--selection", selectionPath, "--live-tool-root", fixture.registryRoot];
  return { ...fixture, selection, selectionPath, save, args };
}

async function renderPortableTools(fixture) {
  const tools = JSON.parse(await readFile(join(ROOT, "manifest", "tools.json"), "utf8")).tools;
  for (const { id } of tools) {
    const rendered = spawnSync(process.execPath, [join(ROOT, "bootstrap", "cli.mjs"), "render-tool", id], { cwd: ROOT, encoding: "utf8" });
    assert.equal(rendered.status, 0, rendered.stderr || rendered.stdout);
    await writeFile(join(fixture.registryRoot, id, "SKILL.md"), rendered.stdout);
    await writeFile(join(fixture.registryRoot, id, "routing.md"), await readFile(join(ROOT, "templates", "local-tools", id, "routing.md")));
  }
}

test("twin audit accepts mirrored commands and an explicitly excluded live skill", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root, { extraSkill: true });
  const report = JSON.parse(run(auditArgs(fixture)).stdout);
  assert.equal(report.ok, true);
  assert.deepEqual(report.portableCommandIds, ["add", "archive", "commands", "decision-queue", "ground", "pre-publication", "teach", "trashness", "trunk-finish"]);
  assert.deepEqual(report.commandSources.map((source) => source.status), Array(fixture.commands.length).fill("match"));
  assert.ok(report.ignoredHostSkills.includes("no-temptation-lockin"));
  assert.deepEqual(report.uncoveredHostSkills, []);
});

test("twin audit requires the installed guided profile's matching topic files", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-guided-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const home = join(root, "home");
  const install = spawnSync(process.execPath, [join(ROOT, "bootstrap", "cli.mjs"), "setup",
    "--home", home, "--hosts", "codex", "--profile", "guided-portable", "--safe", "--apply", "--json"],
  { cwd: ROOT, encoding: "utf8", env: { ...process.env, PATH: join(root, "empty-bin") } });
  assert.equal(install.status, 0, install.stderr || install.stdout);
  fixture.instructions = join(home, ".codex", "AGENTS.md");
  const audit = (expected) => JSON.parse(run(auditArgs(fixture), expected).stdout);
  const clean = audit(0);
  assert.equal(clean.ok, true);
  assert.equal(clean.instructionBlock.profile, "guided-portable");
  const topic = join(home, ".codex", "agent-os-topics", "supervision.md");
  const original = await readFile(topic, "utf8");
  await writeFile(topic, original.replace("Supervisor authority boundary", "Edited boundary"));
  const edited = audit(1).instructionBlock;
  assert.equal(edited.status, "topic-mismatch");
  assert.equal(edited.topic, "supervision");
  await rm(topic);
  const missing = audit(1).instructionBlock;
  assert.equal(missing.status, "topic-missing");
  assert.equal(missing.topic, "supervision");
  await writeFile(topic, original);

  // All bytes remain identical, including when an ancestor of both files moves.
  for (const [path, type, status] of [
    [topic, "file", "topic-mismatch"],
    [dirname(topic), "dir", "topic-mismatch"],
    [fixture.instructions, "file", "root-mismatch"],
    [dirname(fixture.instructions), "dir", "root-mismatch"],
  ]) {
    const moved = join(root, "substitute");
    await rename(path, moved);
    await symlink(moved, path, type);
    assert.equal(audit(1).instructionBlock.status, status, path);
    await rm(path);
    await rename(moved, path);
  }
  assert.equal(audit(0).ok, true);
});

test("platform aliases select the same declared tool set and unknown platforms fail closed", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-platform-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const windows = JSON.parse(run([...auditArgs(fixture), "--platform", "windows"], 1).stdout);
  const win32 = JSON.parse(run([...auditArgs(fixture), "--platform", "win32"], 1).stdout);
  assert.equal(windows.platform, "win32");
  assert.deepEqual(windows.portableTools, win32.portableTools);
  assert.ok(windows.portableTools.includes("obsidian"));
  assert.match(run([...auditArgs(fixture), "--platform", "typo"], 1).stderr, /unsupported --platform/);
});

test("twin audit detects missing and mismatched portable skill content", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  await writeFile(join(fixture.commandRoot, "fallacy-check", "SKILL.md"), "mismatched skill\n");
  await rm(join(fixture.commandRoot, "outcome-loop", "SKILL.md"));
  const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
  assert.match(report.failures.join("\n"), /portable skill content-mismatch: fallacy-check/);
  assert.match(report.failures.join("\n"), /portable skill missing: outcome-loop/);
});

test("required worker workflow accepts a matching reference and unrelated extra skill files", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-workflow-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  await writeFile(join(fixture.commandRoot, "fallacy-check", "unrelated-extra.md"), "host-only notes\n");
  assert.equal(JSON.parse(run(auditArgs(fixture)).stdout).ok, true);
});

test("required worker workflow rejects a missing installed reference", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-workflow-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  await rm(join(fixture.commandRoot, "cover-project", "worker-workflow.md"));
  const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
  assert.match(report.failures.join("\n"), /cover-project.*worker-workflow\.md/);
  assert.match(report.failures.join("\n"), /missing/i);
});

test("required worker workflow rejects a mismatched installed reference", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-workflow-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  await writeFile(join(fixture.commandRoot, "cover-project", "worker-workflow.md"), "stale workflow\n");
  const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
  assert.match(report.failures.join("\n"), /cover-project.*worker-workflow\.md/);
  assert.match(report.failures.join("\n"), /mismatch/i);
});

test("twin audit rejects dangling host skill links before inventory filtering", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  await symlink(join(root, "vanished-skill"), join(fixture.commandRoot, "unlisted-broken-skill"));
  const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
  assert.match(report.failures.join("\n"), /host skill symlink broken-target: .*unlisted-broken-skill/);
});

test("twin audit rejects duplicate enabled skill names and honors an exact Codex disable entry", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const sharedRoot = join(root, "shared-skills");
  const duplicate = join(sharedRoot, "cli-copy", "SKILL.md");
  await mkdir(dirname(duplicate), { recursive: true });
  await writeFile(duplicate, "---\nname: cli-for-agents\ndescription: shared fixture\n---\n");
  const args = [...auditArgs(fixture), "--live-symlink-root", sharedRoot];
  const failed = JSON.parse(run(args, 1).stdout);
  assert.match(failed.failures.join("\n"), /enabled live skill name collision: cli-for-agents/);
  assert.equal(failed.skillNames.collisions[0].entries.length, 2);

  const config = join(root, "config.toml");
  await writeFile(config, `[[skills.config]]\npath = "${duplicate}"\nenabled = false\n`);
  const passing = JSON.parse(run([...args, "--live-codex-config", config]).stdout);
  assert.equal(passing.ok, true);
  assert.deepEqual(passing.skillNames.collisions, []);
  assert.ok(passing.skillNames.disabledPaths.includes(duplicate));
});

test("twin audit reports same-target aliases without treating Codex's realpath deduplication as a collision", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const sharedRoot = join(root, "shared-skills");
  await mkdir(sharedRoot, { recursive: true });
  await symlink(join(fixture.commandRoot, "cli-for-agents"), join(sharedRoot, "cli-alias"));
  const report = JSON.parse(run([...auditArgs(fixture), "--live-symlink-root", sharedRoot]).stdout);
  assert.deepEqual(report.skillNames.collisions, []);
  assert.equal(report.skillNames.aliases.find((item) => item.normalizedName === "cli-for-agents").entries.length, 2);
});

test("twin audit rejects a missing registered tool routing document", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  await rm(join(fixture.registryRoot, "discrawl", "routing.md"));
  const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
  assert.match(report.failures.join("\n"), /registered tool routing missing: discrawl/);
});

test("twin audit rejects two readable contract roots for one registered tool", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-roots-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const alternate = join(root, "alternate-discrawl");
  await mkdir(alternate);
  // Even identical text can drift independently: identity of the authoritative
  // contract, rather than current readability or content equality, is the gate.
  await writeFile(join(alternate, "SKILL.md"), await readFile(join(fixture.registryRoot, "discrawl", "SKILL.md")));
  await writeFile(join(alternate, "routing.md"), "# discrawl routing\n");
  await rm(join(fixture.registryLinkRoot, "discrawl"));
  await symlink(alternate, join(fixture.registryLinkRoot, "discrawl"));
  const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
  assert.match(report.failures.join("\n"), /registered tool.*(?:contract|root|target).*discrawl|registered tool.*discrawl.*(?:contract|root|target)/i);
});

test("twin audit accepts a registry contract alias resolving to the canonical tool root", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-alias-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const alias = join(root, "legacy-contract-alias");
  await symlink(join(fixture.registryRoot, "discrawl"), alias);
  const registry = await readFile(fixture.registry, "utf8");
  await writeFile(fixture.registry, registry.replace(`skill: ${join(fixture.registryRoot, "discrawl", "SKILL.md")}`, `skill: ${join(alias, "SKILL.md")}`));
  assert.equal(JSON.parse(run(auditArgs(fixture)).stdout).ok, true);
});

test("twin audit detects missing and mismatched portable command content", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  await writeFile(join(fixture.commandRoot, "add", "SKILL.md"), "mismatched command\n");
  await rm(join(fixture.commandRoot, "teach", "SKILL.md"));
  const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
  assert.match(report.failures.join("\n"), /content mismatch: add/);
  assert.match(report.failures.join("\n"), /missing from host skill root: teach/);
  assert.equal(report.commandSources.find((source) => source.id === "add").status, "content-mismatch");
  assert.equal(report.commandSources.find((source) => source.id === "teach").status, "missing");
});

test("twin audit rejects portable command links resolving under a forbidden legacy root", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const legacyRoot = join(root, "legacy-agent-system");
  const legacyCommand = join(legacyRoot, "add", "SKILL.md");
  await mkdir(dirname(legacyCommand), { recursive: true });
  await writeFile(legacyCommand, await readFile(join(ROOT, "commands", "add", "SKILL.md"), "utf8"));
  await rm(join(fixture.commandRoot, "add"), { recursive: true });
  await symlink(join(legacyRoot, "add"), join(fixture.commandRoot, "add"));
  const report = JSON.parse(run([...auditArgs(fixture), "--forbid-root", legacyRoot], 1).stdout);
  assert.match(report.failures.join("\n"), /resolves under forbidden root: add/);
  assert.equal(report.commandSources.find((source) => source.id === "add").forbidden, true);
});

test("twin audit still reports unexpected live tool drift", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const tools = JSON.parse(await readFile(join(ROOT, "manifest", "tools.json"), "utf8")).tools.map((item) => item.id);
  await writeFile(fixture.registry, `version: 1\ntools:\n${[...tools.filter((id) => id !== "birdclaw"), "agent-inbox", "vox"].sort().map((id) => `  ${id}:`).join("\n")}\n`);
  assert.match(run(auditArgs(fixture), 1).stdout, /birdclaw/);
});

test("twin audit detects live orchestration skill drift", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  await writeFile(fixture.orchestration, "mismatched orchestration skill\n");
  assert.match(run(auditArgs(fixture), 1).stdout, /live orchestration skill content mismatch/);
});

test("twin audit protects parallel work, scoped exceptions and shared-surface ownership", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-parallel-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const content = await readFile(fixture.instructions, "utf8");
  assert.equal(JSON.parse(run(auditArgs(fixture)).stdout).ok, true);
  const cases = [
    ["blanket single executor", /Run independently actionable implementation, testing and review tracks in parallel[^.]*\./,
      "- For other work, use one executor by default. Automatically use the `orchestration` skill only when required.",
      "run independently actionable implementation, testing and review tracks in parallel"],
    ["global single writer", "Never impose one production writer for the whole project", "Keep one production writer for the whole project",
      "never impose one production writer for the whole project"],
    ["parallel writer isolation", "Parallel feature writers use isolated worktrees or disjoint mutable surfaces", "Parallel feature writers share mutable files",
      "parallel feature writers use isolated worktrees or disjoint mutable surfaces"],
    ["concrete exceptions", "unless explicitly requested or required by an actual dependency", "under any circumstances",
      "unless explicitly requested or required by an actual dependency"],
    ["supervisor shared surface", "keep one writer per shared mutable surface in a checkout and sequence only conflicts", "allow concurrent writers on shared files",
      "keep one writer per shared mutable surface in a checkout and sequence only conflicts"],
    ["constraint changes", "revisit the exception when the constraint changes", "keep the exception permanently",
      "revisit the exception when the constraint changes"],
    ["no project-wide agent cap", "Do not impose an arbitrary fixed cap on independent Codex pages or CLI sessions", "Use no more than four agents for the entire project",
      "do not impose an arbitrary fixed cap on independent codex pages or cli sessions"],
    ["bottleneck-driven dispatch", "Continuously identify the highest-leverage current blocker", "Pick tasks arbitrarily",
      "continuously identify the highest-leverage current blocker"],
  ];
  for (const [name, from, to, missing] of cases) {
    await context.test(name, async () => {
      const mutant = content.replace(from, to);
      assert.notEqual(mutant, content, "policy mutation must reach the actual instruction");
      await writeFile(fixture.instructions, mutant);
      const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
      assert.ok(report.failures.some(message => message.startsWith("live global instructions are missing orchestration policy phrases:") && message.includes(missing)),
        `audit did not identify the lost parallel guard: ${name}`);
    });
  }
});

test("twin audit retains human authority and actual model restrictions under parallel defaults", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-parallel-authority-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const content = await readFile(fixture.instructions, "utf8");
  const phrases = [
    "Respect actual concurrency, model and worker-type restrictions",
    "Select each assignment's model and reasoning effort deliberately when the runtime supports it",
    "Do not dispatch new work to GPT-5.6 models",
    "Choose GPT-6.3 Astra",
    "Only GPT-6.3 Astra (`gpt-6.3-astra`) may design or code important systems that govern our work",
    "Recheck pending and active assignments when this rule changes",
    "Choose GPT-6.3 Astra (`gpt-6.3-astra`) at Medium",
    "Neither model is preferred",
    "Switch only the affected chat in either direction",
    "GPT-6.1 Sol (`gpt-6.1-sol`) at High",
    "immediately ask its lead or another authorized chat",
    "report unavailable settings instead of substituting an unapproved model",
    "ask the human and wait for explicit approval of the concrete target/action",
    "Broad run approval, agent-drafted goals, supervisor technical review, worker recommendations and OS/UAC prompts do not grant this authority",
  ];
  for (const phrase of phrases) {
    await context.test(phrase, async () => {
      const mutant = content.replace(phrase, "[guard removed]");
      assert.notEqual(mutant, content, "authority mutation must reach the actual instruction");
      await writeFile(fixture.instructions, mutant);
      const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
      assert.ok(report.failures.some(message => message.startsWith("live global instructions are missing orchestration policy phrases:") && message.includes(phrase.toLowerCase())),
        `audit did not identify the lost authority/model guard: ${phrase}`);
    });
  }
});

test("twin audit requires necessary handoffs without needless lead messages", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-handoff-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const content = await readFile(fixture.instructions, "utf8");
  for (const phrase of [
    "When delegated work requires another owner to integrate, review, verify, unblock, or continue it",
    "Do not notify the lead for self-contained work",
    "do not send duplicate status messages",
    "report the undelivered handoff as a blocker",
  ]) {
    await context.test(phrase, async () => {
      const mutant = content.replace(phrase, "[handoff rule removed]");
      assert.notEqual(mutant, content, "handoff mutation must reach the instruction");
      await writeFile(fixture.instructions, mutant);
      const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
      assert.ok(report.failures.some(message => message.startsWith("live global instructions are missing orchestration policy phrases:") && message.includes(phrase.toLowerCase())));
    });
  }
});

test("twin audit detects live goal-prompt skill drift", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  await writeFile(fixture.goal, "mismatched goal-prompt skill\n");
  assert.match(run(auditArgs(fixture), 1).stdout, /live goal-prompt content mismatch/);
});

test("twin audit detects a missing conditional workflow summary rule", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const content = await readFile(fixture.instructions, "utf8");
  await writeFile(fixture.instructions, content.replace(/^.*only when the task actually added or changed.*$/mi, ""));
  assert.match(run(auditArgs(fixture), 1).stdout, /missing conditional workflow-summary phrases/);
});

test("twin audit rejects an unreadable absolute skill path in live instructions", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-audit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const content = await readFile(fixture.instructions, "utf8");
  await writeFile(fixture.instructions, `${content}\nRead \`${join(root, "missing", "skills", "declared", "SKILL.md")}\`.\n`);
  const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
  assert.match(report.failures.join("\n"), /live instruction skill path missing/);
});

test("twin audit rejects live instructions that drop mandatory default-branch completion", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-completion-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const before = JSON.parse(run(auditArgs(fixture)).stdout);
  assert.equal(before.ok, true);
  const content = await readFile(fixture.instructions, "utf8");
  await writeFile(fixture.instructions, content.replace(/^.*For completed repository implementation work,.*$/m, ""));
  const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
  assert.match(report.failures.join("\n"), /live global instructions are missing mandatory completion policy/);
});

test("twin audit rejects a missing focus guard even if its old words remain outside the managed block", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-focus-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const original = await readFile(fixture.instructions, "utf8");
  const focus = (await readFile(join(ROOT, "policies", "focus.md"), "utf8")).trim();
  assert.ok(original.includes(focus), "fixture must first contain the full focus policy");
  await writeFile(fixture.instructions, `${focus}\n\n${original.replace(focus, "# Focus Protection\n\n[deleted guard]")}`);
  const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
  assert.equal(report.instructionBlock.status, "content-mismatch");
  assert.match(report.failures.join("\n"), /live managed instruction block content-mismatch/);
});

test("twin audit fails closed on malformed, repeated and unknown-profile instruction markers", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-markers-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const original = await readFile(fixture.instructions, "utf8");
  const mutants = [
    [original.replace("<!-- agent-os:end -->", ""), "malformed"],
    [`${original}\n<!-- agent-os:end -->`, "malformed"],
    [original.replace("<!-- agent-os:start profile=strict-portable -->", "<!-- agent-os:start profile=unknown -->"), "unknown-profile"],
    [`<!-- agent-os:end -->\n${original}`, "malformed"],
    [`${original}\n<!-- agent-os:start profile=strict-portable-- >`, "malformed"],
    [`${original}\n<!-- agent-os:end-- >`, "malformed"],
  ];
  for (const [content, expected] of mutants) {
    await writeFile(fixture.instructions, content);
    const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
    assert.equal(report.instructionBlock.status, expected);
    assert.ok(report.failures.includes(`live managed instruction block ${expected}`));
  }
});

test("twin audit allows an owner identity appendix without weakening portable policy comparison", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-identity-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  const original = await readFile(fixture.instructions, "utf8");
  await writeFile(fixture.instructions, original.replace("\n\n<!-- agent-os:end -->", "\n\n# Local Identity\n- Owner preference: fixture only.\n\n<!-- agent-os:end -->"));
  const report = JSON.parse(run(auditArgs(fixture)).stdout);
  assert.equal(report.instructionBlock.status, "match");
});

test("twin audit compares detailed tool routing as well as its discoverable skill", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-routing-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  await renderPortableTools(fixture);
  const args = [...auditArgs(fixture), "--live-tool-root", fixture.registryRoot];
  assert.equal(JSON.parse(run(args).stdout).ok, true);
  const routingPath = join(fixture.registryRoot, "discrawl", "routing.md");
  const original = await readFile(routingPath, "utf8");
  // A harmless-looking change must be caught even while the entrypoint skill
  // and all paths still match, because this file holds moved safety behavior.
  await writeFile(routingPath, `${original}\nUndeclared routing change.\n`);
  let report = JSON.parse(run(args, 1).stdout);
  assert.match(report.failures.join("\n"), /portable tool contract content-mismatch: discrawl/);
  await rm(routingPath);
  report = JSON.parse(run(args, 1).stdout);
  assert.match(report.failures.join("\n"), /registered tool routing missing: discrawl/);
});

test("twin audit binds registered contracts to the audited root even when registry and discovery agree elsewhere", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-bound-root-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  await renderPortableTools(fixture);
  const canonical = join(fixture.registryRoot, "discrawl");
  const alias = join(root, "canonical-discrawl-alias");
  await symlink(canonical, alias);
  const originalRegistry = await readFile(fixture.registry, "utf8");
  const declaredSkill = `skill: ${join(canonical, "SKILL.md")}`;
  await writeFile(fixture.registry, originalRegistry.replace(declaredSkill, `skill: ${join(alias, "SKILL.md")}`));
  const args = [...auditArgs(fixture), "--live-tool-root", fixture.registryRoot];
  // Different spelling of the same real contract remains valid, including when
  // the explicit audited root is supplied.
  assert.equal(JSON.parse(run(args).stdout).ok, true);

  const alternate = join(root, "second-discrawl-root");
  await mkdir(alternate);
  await writeFile(join(alternate, "SKILL.md"), `${await readFile(join(canonical, "SKILL.md"), "utf8")}\nDrifted active skill.\n`);
  await writeFile(join(alternate, "routing.md"), `${await readFile(join(canonical, "routing.md"), "utf8")}\nDrifted active routing.\n`);
  await writeFile(fixture.registry, originalRegistry.replace(declaredSkill, `skill: ${join(alternate, "SKILL.md")}`));
  await rm(join(fixture.registryLinkRoot, "discrawl"));
  await symlink(alternate, join(fixture.registryLinkRoot, "discrawl"));
  // Registry and discovery now agree, and the explicit audit root still holds
  // pristine generated files. Neither of those facts certifies the active pair.
  const report = JSON.parse(run(args, 1).stdout);
  assert.ok(report.failures.includes("portable tool contract root-mismatch: discrawl"));
  assert.equal(report.failures.some((failure) => failure.includes("competing contract roots")), false, "this challenge must expose the audited-root gap rather than the simpler registry/link mismatch");
});


test("orchestration's moved coordination and result projection remain required twin assets", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-context-assets-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await writeFixture(root);
  for (const file of ["references/coordination.md", "references/context-efficiency.md", "scripts/worker-status.mjs"]) {
    const path = join(fixture.commandRoot, "orchestration", file);
    const original = await readFile(path);
    await rm(path);
    const report = JSON.parse(run(auditArgs(fixture), 1).stdout);
    assert.ok(report.failures.some(message => message.includes("orchestration") && message.includes(file) && message.includes("missing")), file);
    await writeFile(path, original);
  }
});

test("declared selection audits only intended canonical assets, while missing selected and undeclared installed artifacts fail", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-selection-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await selectedFixture(root);
  const baseline = JSON.parse(run(fixture.args).stdout);
  assert.equal(baseline.ok, true);
  assert.deepEqual(baseline.portableCommandIds, ["trunk-finish"]);
  assert.deepEqual(baseline.portableSkills.map((item) => item.id), fixture.selection.skills);
  const entrypoint = join(fixture.commandRoot, "agent-os", "SKILL.md");
  const original = await readFile(entrypoint);
  await rm(entrypoint);
  assert.match(run(fixture.args, 1).stdout, /portable skill missing: agent-os/);
  await writeFile(entrypoint, original);
  for (const id of ["book", "undeclared-extra"]) {
    const path = join(fixture.commandRoot, id);
    await mkdir(path);
    await writeFile(join(path, "SKILL.md"), `---\nname: ${id}\ndescription: fixture\n---\n`);
    assert.match(run(fixture.args, 1).stdout, new RegExp(`live skills missing from Agent OS inventory: ${id}`));
    await rm(path, { recursive: true });
  }
  const command = join(fixture.commandRoot, "trunk-finish", "SKILL.md");
  await rm(command);
  assert.match(run(fixture.args, 1).stdout, /portable command missing from host skill root: trunk-finish/);
});

test("selected instruction variants reject lost guards, wrong/repeated markers and changed declared suffixes", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-variant-guards-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await selectedFixture(root);
  const original = await readFile(fixture.instructions, "utf8");
  // Keep every removed word outside the block: only the managed body is authority.
  for (const title of ["# Secrets", "# External Actions", "# Focus Protection", "# Task Orchestration", "# Twin Synchronization"]) {
    assert.ok(original.includes(title), `expected real owner guard ${title}`);
    await writeFile(fixture.instructions, `${original.replace(title, "# Removed Guard")}\n${title}\n`);
    assert.match(run(fixture.args, 1).stdout, /live managed instruction block content-mismatch/);
  }
  for (const guard of ["Never print decrypted values", "require the exact target and content/action", "Every `/goal` activates", "Choose GPT-6.3 Astra"]) {
    assert.ok(original.includes(guard), `expected real behavioral guard ${guard}`);
    await writeFile(fixture.instructions, `${original.replace(guard, "[guard removed]")}\n${guard}\n`);
    assert.match(run(fixture.args, 1).stdout, /live managed instruction block content-mismatch/);
  }
  for (const mutant of [original.replace("<!-- agent-os:end -->", ""), `${original}\n<!-- agent-os:end -->`, original.replace("profile=windows-suite", "profile=strict-portable")]) {
    await writeFile(fixture.instructions, mutant);
    assert.match(run(fixture.args, 1).stdout, /live managed instruction block (malformed|profile-mismatch)/);
  }
  fixture.selection.instructions.suffixPath = "policies/external-actions.md";
  await fixture.save();
  const suffix = await readFile(join(ROOT, fixture.selection.instructions.suffixPath), "utf8");
  await writeFile(fixture.instructions, `${original}\n${suffix}`);
  assert.equal(JSON.parse(run(fixture.args).stdout).ok, true);
  await writeFile(fixture.instructions, `${original}\n${suffix}\nUndeclared suffix change.`);
  assert.match(run(fixture.args, 1).stdout, /live managed instruction block suffix-mismatch/);
});

test("an explicitly selected independent Claude rule is audited for presence and exact contents", async context => {
  const temp = process.platform === "win32" ? tmpdir() : await realpath(tmpdir());
  const root = await mkdtemp(join(temp, "agent-os-twin-independent-rule-"));
  context.after(() => rm(root, {recursive:true, force:true}));
  const fixture = await selectedFixture(root);
  const rule = join(root, "agent-os-context.md");
  const args = [...fixture.args, "--live-context-rule", rule];
  assert.equal(JSON.parse(run(args, 1).stdout).contextRule.status, "missing");
  await writeFile(rule, await readFile(join(ROOT, "templates/instructions/context-route.md")));
  assert.equal(JSON.parse(run(args).stdout).contextRule.status, "match");
  await writeFile(rule, "Independent edit");
  assert.equal(JSON.parse(run(args, 1).stdout).contextRule.status, "content-mismatch");
  const linked = join(root, "linked-parent");
  const actual = join(root, "actual-parent");
  await mkdir(join(actual, "rules"), { recursive: true });
  await writeFile(join(actual, "rules", "rule.md"), await readFile(join(ROOT, "templates/instructions/context-route.md")));
  await symlink(actual, linked, process.platform === "win32" ? "junction" : "dir");
  const viaLink = [...fixture.args, "--live-context-rule", join(linked, "rules", "rule.md")];
  assert.equal(JSON.parse(run(viaLink, 1).stdout).contextRule.status, "root-mismatch");
});

test("selection keeps routed files exact and rejects unknown, duplicate, conflicting and escaping declarations", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-selection-validation-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await selectedFixture(root);
  const routed = join(fixture.commandRoot, "orchestration", "references", "coordination.md");
  const original = await readFile(routed);
  await writeFile(routed, `${original}\nMissing authority.`);
  assert.match(run(fixture.args, 1).stdout, /portable skill content-mismatch: orchestration/);
  await rm(routed);
  assert.match(run(fixture.args, 1).stdout, /portable skill missing: orchestration/);
  await writeFile(routed, original);
  const selection = structuredClone(fixture.selection);
  const mutants = [
    { ...selection, skills: [...selection.skills, "unknown"] },
    { ...selection, skills: [...selection.skills, "orchestration"] },
    { ...selection, unknown: true },
    { ...selection, hostSkills: [{ id: "private-helper", reason: "" }] },
    { ...selection, hostSkills: [{ id: "book", reason: "Avoid required checks" }] },
    { ...selection, instructions: { ...selection.instructions, path: "../outside.md" } },
    { ...selection, instructions: { ...selection.instructions, path: "C:/machine/private.md" } },
    { ...selection, variants: { skills: { book: { path: "skills/book/SKILL.md", reason: "unselected" } } } },
    { ...selection, skills: selection.skills.filter((id) => id !== "orchestration") },
    { ...selection, instructions: { ...selection.instructions, requiredSkills: ["orchestration", "orchestration"] } },
    { ...selection, rules: { mode: "ignore", reason: "Invalid mode" } },
    { ...selection, rules: { mode: "host-owned", reason: "" } },
    { ...selection, rules: { mode: "host-owned", reason: "Explicit boundary", allow: true } },
  ];
  for (const mutant of mutants) {
    await writeFile(fixture.selectionPath, JSON.stringify(mutant));
    const result = run(fixture.args, 1);
    assert.match(result.stderr, /selection|instructions|rules|hostSkills|host-only exclusion|repository-relative|escapes|variants/);
    assert.equal(result.stdout, "");
  }
});

test("explicit tool and entrypoint variants retain canonical root/link and routing checks", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-selected-artifact-variants-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await selectedFixture(root);
  fixture.selection.variants = {
    tools: { obsidian: { skillPath: "templates/local-tools/windows/obsidian/SKILL.md", routingPath: "templates/local-tools/obsidian/routing.md", reason: "Reviewed installed-version fixture contract" } },
    commands: { "trunk-finish": { path: "templates/host-contracts/windows/commands/trunk-finish/SKILL.md", reason: "Preserve owner finish authority" } },
    skills: { "goal-prompt": { path: "templates/host-contracts/windows/skills/goal-prompt/SKILL.md", reason: "Preserve owner goal policy" } },
  };
  await fixture.save();
  await writeFile(join(fixture.registryRoot, "obsidian", "SKILL.md"), await readFile(join(ROOT, fixture.selection.variants.tools.obsidian.skillPath)));
  await writeFile(join(fixture.commandRoot, "trunk-finish", "SKILL.md"), await readFile(join(ROOT, fixture.selection.variants.commands["trunk-finish"].path)));
  await writeFile(fixture.goal, await readFile(join(ROOT, fixture.selection.variants.skills["goal-prompt"].path)));
  assert.equal(JSON.parse(run(fixture.args).stdout).ok, true);
  await writeFile(join(fixture.registryRoot, "obsidian", "routing.md"), "changed route");
  assert.match(run(fixture.args, 1).stdout, /portable tool contract content-mismatch: obsidian/);
  await rm(join(fixture.registryRoot, "obsidian", "routing.md"));
  assert.match(run(fixture.args, 1).stdout, /registered tool routing missing: obsidian/);
  const registry = JSON.parse(await readFile(fixture.registry, "utf8"));
  delete registry.tools[0].skill_symlink;
  await writeFile(fixture.registry, JSON.stringify(registry));
  assert.match(run(fixture.args, 1).stdout, /registered tool skill link not-declared: obsidian/);
  delete registry.tools[0].skill;
  await writeFile(fixture.registry, JSON.stringify(registry));
  assert.match(run(fixture.args, 1).stdout, /registered tool skill not-declared: obsidian/);
});

test("selected contract-only entrypoints are exact and host-only exclusions are explicit", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-twin-contract-only-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await selectedFixture(root);
  fixture.selection.skills.push("agent-secrets");
  const path = join(fixture.commandRoot, "agent-secrets");
  await mkdir(path);
  await writeFile(join(path, "SKILL.md"), await readFile(join(ROOT, "skills/agent-secrets/SKILL.md")));
  const hostPath = join(fixture.commandRoot, "private-helper");
  await mkdir(hostPath);
  await writeFile(join(hostPath, "SKILL.md"), "---\nname: private-helper\ndescription: host-local fixture\n---\n");
  fixture.selection.hostSkills.push({ id: "private-helper", reason: "Explicit host-only fixture" });
  await fixture.save();
  assert.equal(JSON.parse(run(fixture.args).stdout).ok, true);
  await writeFile(join(path, "SKILL.md"), "wrong selected contract");
  assert.match(run(fixture.args, 1).stdout, /portable skill content-mismatch: agent-secrets/);
});

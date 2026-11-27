import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, chmod, lstat, mkdir, readFile, readlink, realpath, rm, rmdir, stat, symlink, writeFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { platform } from "node:os";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { portablePath } from './portable-test-support.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "bootstrap", "cli.mjs");
const SANDBOX = join(ROOT, ".sandbox", `integration-${process.pid}`);
const WINDOWS = platform() === "win32";
const PLATFORM_TOOL_IDS = WINDOWS
  ? ["obsidian", "opencli", "rdt-cli", "rea", "twitter-cli", "wacli", "wacrawl", "xurl", "yt-dlp", "youtube"]
  : ["asc", "birdclaw", "discrawl", "instagram-cli", "notcrawl", "notebridge", "notion", "obsidian", "opencap", "opencli", "peekaboo", "rdt-cli", "rea", "remindctl", "spogo", "twitter-cli", "wacli", "wacrawl", "xurl", "yt-dlp", "youtube"];

test.after(async () => {
  await rm(SANDBOX, { recursive: true, force: true });
  await rmdir(join(ROOT, ".sandbox")).catch((error) => {
    if (!["ENOENT", "ENOTEMPTY"].includes(error.code)) throw error;
  });
});

async function exists(target) {
  try { await access(target, fsConstants.F_OK); return true; } catch { return false; }
}

function run(args, expectedStatus = 0, env = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env } });
  assert.equal(result.status, expectedStatus, `command failed: ${args.join(" ")}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  return result;
}

test("safe setup is a core-only no-write preview", async (context) => {
  const root = join(SANDBOX, "safe-preview");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const summary = JSON.parse(run(["setup", "--home", home, "--safe", "--json"]).stdout);
  assert.equal(summary.apply, false);
  assert.equal(summary.safe, true);
  assert.deepEqual(summary.packs, ["core"]);
  assert.equal(summary.externalTools.length, 0);
  assert.equal(summary.operations.some((item) => item.id === "codex:allow-rules"), false);
  assert.equal(await exists(home), false);
});

test("full deployment renders central registry, host symlinks, rules, status and safe uninstall", async (context) => {
  const root = join(SANDBOX, "lifecycle");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const codexInstructions = join(home, ".codex", "AGENTS.md");
  await mkdir(dirname(codexInstructions), { recursive: true });
  await writeFile(codexInstructions, "# Existing User Policy\n\nKeep this text.\n", "utf8");
  const noTools = { PATH: join(root, "empty-bin") };

  const setup = JSON.parse(run(["setup", "--home", home, "--apply", "--json"], 0, noTools).stdout);
  if (WINDOWS) assert.equal(setup.profile, "windows-suite");
  assert.equal(setup.conflicts, 0);
  assert.match(await readFile(codexInstructions, "utf8"), /Existing User Policy/);
  const registry = join(home, ".agent-os", "local-tools", "registry.json");
  assert.equal(JSON.parse(await readFile(registry, "utf8")).tools.length, PLATFORM_TOOL_IDS.length);
  for (const id of PLATFORM_TOOL_IDS) {
    const deployed = join(home, ".agent-os", "local-tools", "tools", id);
    assert.equal(await readFile(join(deployed, "routing.md"), "utf8"), await readFile(join(ROOT, "templates", "local-tools", id, "routing.md"), "utf8"), `${id} lost its detailed routing contract`);
    assert.match(await readFile(join(deployed, "SKILL.md"), "utf8"), /Read sibling `routing\.md` before operation/, `${id} does not load its preserved safeguards`);
  }
  const launcher = join(home, ".local", "bin", WINDOWS ? "agent-os.cmd" : "agent-os");
  if (WINDOWS) assert.match(await readFile(launcher, "utf8"), /bootstrap\\cli\.mjs/);
  else {
    assert.ok((await lstat(launcher)).isSymbolicLink());
    assert.equal(await realpath(launcher), join(ROOT, "bin", "agent-os"));
  }
  const launcherSmoke = WINDOWS
    ? spawnSync("cmd.exe", ["/d", "/s", "/c", launcher, "validate"], { cwd: root, encoding: "utf8", env: process.env })
    : spawnSync(launcher, ["validate"], { cwd: root, encoding: "utf8", env: process.env });
  assert.equal(launcherSmoke.status, 0, `launcher failed:\nstdout: ${launcherSmoke.stdout}\nstderr: ${launcherSmoke.stderr}`);
  assert.equal(JSON.parse(launcherSmoke.stdout).ok, true);
  const primaryTool = WINDOWS ? "opencli" : "birdclaw";
  const reaMetadata = join(home, ".codex", "skills", "rea", "agents", "openai.yaml");
  assert.match(await readFile(reaMetadata, "utf8"), /allow_implicit_invocation: false/);
  const codexLink = join(home, ".codex", "skills", primaryTool);
  const claudeLink = join(home, ".claude", "skills", primaryTool);
  assert.ok((await lstat(codexLink)).isSymbolicLink());
  assert.ok((await lstat(claudeLink)).isSymbolicLink());
  assert.match(await readFile(join(codexLink, "SKILL.md"), "utf8"), /## Preflight/);
  const toolRequirements = {
    rea: "rea capabilities --json", asc: "asc auth status --validate", birdclaw: "birdclaw sync", discrawl: "discrawl sync --full", "instagram-cli": "no Instagram website", notcrawl: "notcrawl sync --source desktop", notebridge: "notebridge --format json doctor", notion: "notion auth status", obsidian: "obsidian search", opencap: "opencap record status", opencli: "opencli twitter bookmark-folders", peekaboo: "peekaboo list windows", "rdt-cli": "rdt search", remindctl: "remindctl list", spogo: "spogo auth status", "twitter-cli": "twitter search", wacli: "wacli --read-only --json doctor", wacrawl: "wacrawl sync", xurl: "xurl --help", "yt-dlp": "--no-playlist", youtube: "watch later",
  };
  for (const [id, phrase] of Object.entries(toolRequirements).filter(([id]) => PLATFORM_TOOL_IDS.includes(id))) {
    const content = await readFile(join(home, ".agent-os", "local-tools", "tools", id, "SKILL.md"), "utf8");
    for (const heading of ["## Setup and configuration", "## Tool-specific workflow", "## Data and authentication", "## Preflight", "## Freshness", "## Bounded reads and freshness operations", "## Guarded writes", "## Limitations", "## Troubleshooting"]) assert.match(content, new RegExp(heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(content, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), `${id} lacks its canonical requirement`);
  }
  if (PLATFORM_TOOL_IDS.includes("remindctl")) {
    const remindctlContract = await readFile(join(home, ".agent-os", "local-tools", "tools", "remindctl", "SKILL.md"), "utf8");
    assert.match(remindctlContract, /Native Urgent is unsupported/i);
    assert.match(remindctlContract, /leave priority unset unless the user explicitly requests/i);
  }
  if (PLATFORM_TOOL_IDS.includes("notebridge")) {
    const noteBridgeContract = await readFile(join(home, ".agent-os", "local-tools", "tools", "notebridge", "SKILL.md"), "utf8");
    assert.match(noteBridgeContract, /retrieve raw_content/i);
    assert.match(noteBridgeContract, /create\/update\/append\/replace\/move\/delete require --if-match HASH/);
    assert.match(noteBridgeContract, /--view structured/);
    assert.match(noteBridgeContract, /checklist states unavailable/i);
    assert.match(noteBridgeContract, /existing title explicitly/i);
    assert.match(noteBridgeContract, /original-content prefix/i);
  }
  assert.match(await readFile(join(home, ".codex", "rules", "agent-os.rules"), "utf8"), new RegExp(`prefix_rule\\(pattern=\\["${WINDOWS ? "opencli" : "birdclaw"}"\\]`));
  if (!WINDOWS) assert.ok((await readlink(codexLink)).includes(".agent-os/local-tools/tools/birdclaw"));
  for (const id of ["add", "archive", "commands", "ground", "pre-publication", "teach", "trashness", "trunk-finish"]) {
    assert.match(await readFile(join(home, ".codex", "skills", id, "SKILL.md"), "utf8"), new RegExp(`name: ${id}`));
    assert.match(await readFile(join(home, ".claude", "commands", `${id}.md`), "utf8"), new RegExp(`name: ${id}`));
  }
  for (const hostHome of [join(home, ".codex"), join(home, ".claude")]) {
    const orchestration = await readFile(join(hostHome, "skills", "orchestration", "SKILL.md"), "utf8");
    assert.match(orchestration, /name: orchestration/);
    assert.match(orchestration, /## Completion Gate/);
    assert.match(await readFile(join(hostHome, "skills", "pamphlet", "SKILL.md"), "utf8"), /name: pamphlet/);
    assert.match(await readFile(join(hostHome, "skills", "publication-safety", "scripts", "guard.py"), "utf8"), /def scan\(/);
  }
  const [skillsManifest, packsManifest] = await Promise.all([
    readFile(join(ROOT, "manifest", "skills.json"), "utf8").then(JSON.parse),
    readFile(join(ROOT, "manifest", "packs.json"), "utf8").then(JSON.parse),
  ]);
  const selectedSkillIds = new Set(packsManifest.packs.filter((pack) => setup.packs.includes(pack.id)).flatMap((pack) => pack.skills ?? []));
  const expectedSkills = skillsManifest.skills.filter((skill) => selectedSkillIds.has(skill.id) && skill.path && skill.disposition !== "portable-core-contract");
  for (const hostHome of [join(home, ".codex"), join(home, ".claude")]) {
    for (const skill of expectedSkills) assert.match(await readFile(join(hostHome, "skills", skill.id, "SKILL.md"), "utf8"), new RegExp(`name: ${skill.id}`));
  }

  const status = JSON.parse(run(["status", "--home", home, "--json"], 0, noTools).stdout);
  assert.equal(status.reportSchema, 2);
  assert.equal(status.installed, true);
  assert.deepEqual(status.drift, []);
  const statusTool = WINDOWS ? "opencli" : "notion";
  assert.equal(status.tools.find((item) => item.id === statusTool).cli.status, "absent");
  assert.equal(status.tools.find((item) => item.id === statusTool).vault.status, WINDOWS ? "not-required" : "unconfigured");
  if (!WINDOWS) assert.equal(status.tools.find((item) => item.id === "remindctl").permissions.status, "unknown");
  assert.equal(status.tools.find((item) => item.id === "wacli").authentication.status, "unknown");
  assert.equal(status.tools.find((item) => item.id === "wacli").authentication.evidence, "not-probed");
  const doctor = JSON.parse(run(["doctor", "--home", home, "--json"], 0, noTools).stdout);
  assert.equal(doctor.ok, true);
  assert.deepEqual(doctor.readinessSummary, status.readinessSummary);
  assert.match(doctor.nextActions[1], /install/);
  const catalogue = JSON.parse(run(["status", "--home", home, "--catalog", "--json"], 0, noTools).stdout);
  if (!WINDOWS) {
    const noteBridgeEntry = catalogue.classifiedCatalogue.find((item) => item.id === "notebridge" && item.group === "personal-slash-commands");
    assert.equal(noteBridgeEntry.invocation, "/notebridge");
    assert.equal(noteBridgeEntry.source, "manifest/tools.json");
    assert.equal(noteBridgeEntry.sourcePath, "<CODEX_HOME>/skills/notebridge/SKILL.md");
    assert.equal(noteBridgeEntry.status, "installed");
    assert.match(noteBridgeEntry.description, /Contract 1.0.1/);
  }
  assert.equal(catalogue.workflows.length, 7);
  assert.ok(catalogue.hostSkills.codex.includes(WINDOWS ? "opencli" : "birdclaw"));
  assert.deepEqual(catalogue.automations, []);
  assert.deepEqual(catalogue.plugins, []);
  assert.deepEqual(catalogue.workflows.map((item) => item.id), ["core", "local-productivity", "research", "communication", "creator", "macos-development", "web-development"]);
  assert.deepEqual(catalogue.classifiedCatalogue.map((item) => item.group).filter((item, index, all) => index === all.indexOf(item)), ["personal-slash-commands", "workflows", "local-tools", "standalone-skills"]);
  assert.equal(catalogue.classifiedCatalogue.find((item) => item.id === (WINDOWS ? "opencli" : "birdclaw") && item.group === "local-tools").source, "managed local-tools registry");
  for (const id of PLATFORM_TOOL_IDS) {
    const command = catalogue.classifiedCatalogue.find((item) => item.id === id && item.group === "personal-slash-commands");
    assert.ok(command, `${id} is missing its reusable-skill command entry`);
    assert.equal(command.source, "manifest/tools.json");
    assert.match(command.invocation, new RegExp(`^[/$]${id}$`));
    assert.equal(command.status, "installed");
    assert.equal(command.sourcePath, `<CODEX_HOME>/skills/${id}/SKILL.md`);
    assert.ok(command.description, `${id} command entry needs a useful purpose`);
  }

  const beforeUpdate = await readFile(join(home, ".agent-os", "state.json"), "utf8");
  const update = JSON.parse(run(["update", "--home", home, "--safe", "--json"], 0, noTools).stdout);
  assert.equal(update.apply, false);
  assert.equal(await readFile(join(home, ".agent-os", "state.json"), "utf8"), beforeUpdate);

  const preview = JSON.parse(run(["safe-uninstall", "--home", home, "--json"], 0, noTools).stdout);
  assert.equal(preview.apply, false);
  run(["safe-uninstall", "--home", home, "--apply", "--json"], 0, noTools);
  assert.match(await readFile(codexInstructions, "utf8"), /Existing User Policy/);
  assert.equal(await exists(codexLink), false);
  assert.equal(await exists(launcher), false);
  assert.deepEqual(JSON.parse(await readFile(join(home, ".agent-os", "state.json"), "utf8")).managed, []);
});

test("status requires executable binaries and reports every independent readiness action", { skip: WINDOWS }, async (context) => {
  const root = join(SANDBOX, "truthful-readiness");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const fakeBin = join(root, "bin");
  await mkdir(fakeBin, { recursive: true });
  await writeFile(join(fakeBin, "asc"), "not executable\n", "utf8");
  await writeFile(join(fakeBin, "notcrawl"), "#!/bin/sh\nexit 0\n", "utf8");
  await chmod(join(fakeBin, "notcrawl"), 0o755);
  run(["setup", "--home", home, "--apply", "--json"], 0, { PATH: fakeBin });
  const status = JSON.parse(run(["status", "--home", home, "--json"], 0, { PATH: fakeBin }).stdout);
  const asc = status.tools.find((item) => item.id === "asc");
  assert.equal(asc.cli.status, "absent");
  assert.equal(asc.vault.status, "unconfigured");
  assert.equal(asc.authentication.status, "unknown");
  assert.ok(asc.readiness.actions.some((item) => /install/.test(item)));
  assert.ok(asc.readiness.actions.some((item) => /encrypted record/.test(item)));
  assert.ok(asc.readiness.actions.some((item) => /Choose one supported authentication route/.test(item)));
  const notcrawl = status.tools.find((item) => item.id === "notcrawl");
  assert.equal(notcrawl.authentication.mode, "any-of");
  assert.equal(notcrawl.vault.status, "unconfigured");
  assert.equal(notcrawl.readiness.status, "preflight-required");
  assert.ok(notcrawl.readiness.actions.some((item) => /Choose one supported authentication route/.test(item)));
});

test("vault adapter binding is preview-first, metadata-only, and reversible", { skip: WINDOWS }, async (context) => {
  const root = join(SANDBOX, "vault-adapter");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const vaultRoot = join(home, "agent-vault");
  const helper = join(vaultRoot, "scripts", "agent-secrets");
  await mkdir(dirname(helper), { recursive: true });
  await writeFile(helper, "#!/bin/sh\n[ \"$1\" = list ] || exit 91\n[ -z \"${FAKE_API_TOKEN+x}\" ] || exit 92\nprintf 'tools/notion.sops.yaml\\ntools/notion.sops.env\\ntools/asc.sops.yaml\\n'\n", "utf8");
  await chmod(helper, 0o755);
  run(["setup", "--home", home, "--apply", "--json"]);
  const configPath = join(home, ".agent-os", "config.json");
  const before = await readFile(configPath, "utf8");
  run(["vault", "bind", "--home", home, "--kind", "agent-secrets", "--root", vaultRoot, "--helper", "/bin/sh", "--json"], 1);
  assert.equal(await readFile(configPath, "utf8"), before);
  const preview = JSON.parse(run(["vault", "bind", "--home", home, "--kind", "agent-secrets", "--root", vaultRoot, "--json"]).stdout);
  assert.equal(preview.apply, false);
  assert.equal(preview.adapter.status, "available");
  assert.equal(await readFile(configPath, "utf8"), before);
  run(["vault", "bind", "--home", home, "--kind", "agent-secrets", "--root", vaultRoot, "--apply", "--json"]);
  const bound = JSON.parse(await readFile(configPath, "utf8"));
  assert.deepEqual(bound.vaultAdapter, { version: 1, kind: "agent-secrets", root: vaultRoot, helper: "scripts/agent-secrets", recordIds: {} });
  const status = JSON.parse(run(["status", "--home", home, "--json"], 0, { FAKE_API_TOKEN: "must-not-reach-helper" }).stdout);
  assert.equal(status.vault.adapter.status, "available");
  assert.equal(status.tools.find((item) => item.id === "notion").vault.status, "records-present-unverified");
  assert.equal(status.tools.find((item) => item.id === "notion").vault.usability, "unknown");
  assert.equal(status.tools.find((item) => item.id === "asc").vault.status, "incomplete");
  const helperBefore = await readFile(helper, "utf8");
  const unbindPreview = JSON.parse(run(["vault", "unbind", "--home", home, "--json"]).stdout);
  assert.equal(unbindPreview.apply, false);
  assert.equal(JSON.parse(await readFile(configPath, "utf8")).vaultAdapter.kind, "agent-secrets");
  run(["vault", "unbind", "--home", home, "--apply", "--json"]);
  assert.equal(JSON.parse(await readFile(configPath, "utf8")).vaultAdapter, "");
  assert.equal(await readFile(helper, "utf8"), helperBefore);
  const legacy = { ...JSON.parse(await readFile(configPath, "utf8")), vaultAdapter: "legacy-adapter" };
  await writeFile(configPath, `${JSON.stringify(legacy, null, 2)}\n`);
  const legacyStatus = JSON.parse(run(["status", "--home", home, "--json"]).stdout);
  assert.deepEqual(legacyStatus.vault.adapter, { status: "invalid", reason: "legacy-string-unsupported", recordCount: 0 });
});

test("adopt-existing refuses file ownership through an unowned directory symlink", async (context) => {
  const root = join(SANDBOX, "adopt-symlink-ancestor");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const externalSkill = join(root, "external-agent-os-skill");
  const source = await readFile(join(ROOT, "skills", "agent-os", "SKILL.md"), "utf8");
  await mkdir(externalSkill, { recursive: true });
  await writeFile(join(externalSkill, "SKILL.md"), source);
  await mkdir(join(home, ".codex", "skills"), { recursive: true });
  await symlink(externalSkill, join(home, ".codex", "skills", "agent-os"));

  const preview = JSON.parse(run(["setup", "--home", home, "--safe", "--adopt-existing", "--json"]).stdout);
  const operation = preview.operations.find((item) => item.id === "codex:skill:agent-os:SKILL.md");
  assert.equal(operation.status, "conflict");
  assert.match(operation.reason, /symlink ancestor/);
  run(["setup", "--home", home, "--safe", "--adopt-existing", "--apply", "--json"], 1);
  assert.equal(await readFile(join(externalSkill, "SKILL.md"), "utf8"), source);
});

test("reconcile-instructions refreshes only an exact managed instruction ledger", async (context) => {
  const root = join(SANDBOX, "reconcile-managed-block");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const noTools = { PATH: join(root, "empty-bin") };
  run(["setup", "--home", home, "--safe", "--apply", "--json"], 0, noTools);
  const agents = join(home, ".codex", "AGENTS.md");
  const before = await readFile(agents, "utf8");
  const statePath = join(home, ".agent-os", "state.json");
  const state = JSON.parse(await readFile(statePath, "utf8"));
  const record = state.managed.find((item) => item.path === agents);
  record.blockHash = "stale-ledger-hash";
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`);

  const preview = JSON.parse(run(["reconcile-instructions", "--home", home, "--safe", "--json"], 0, noTools).stdout);
  assert.deepEqual(preview.operations.map((item) => item.id), ["codex:instructions", "claude-code:instructions"]);
  assert.equal(preview.operations.find((item) => item.id === "codex:instructions").status, "adopt");
  run(["reconcile-instructions", "--home", home, "--safe", "--apply", "--json"], 0, noTools);
  assert.equal(await readFile(agents, "utf8"), before);
  const reconciled = JSON.parse(await readFile(statePath, "utf8"));
  assert.notEqual(reconciled.managed.find((item) => item.path === agents).blockHash, "stale-ledger-hash");
  assert.deepEqual(JSON.parse(run(["status", "--home", home, "--json"], 0, noTools).stdout).drift, []);

  await writeFile(agents, before.replace("# Core Agent Policy", "# Tampered Core Agent Policy"));
  const conflict = JSON.parse(run(["reconcile-instructions", "--home", home, "--safe", "--json"], 0, noTools).stdout);
  assert.equal(conflict.operations[0].status, "conflict");
  run(["reconcile-instructions", "--home", home, "--safe", "--apply", "--json"], 1, noTools);
  await writeFile(agents, before);
});

test("status and doctor report an unmanaged dangling host skill link", async (context) => {
  const root = join(SANDBOX, "dangling-host-skill");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const noTools = { PATH: join(root, "empty-bin") };
  run(["setup", "--home", home, "--safe", "--apply", "--json"], 0, noTools);
  await symlink(join(root, "vanished-skill"), join(home, ".codex", "skills", "unmanaged-broken"));
  const status = JSON.parse(run(["status", "--home", home, "--json"], 0, noTools).stdout);
  assert.ok(status.drift.some((item) => portablePath(item.path).endsWith("/.codex/skills/unmanaged-broken") && item.status === "broken-target"));
  const doctor = JSON.parse(run(["doctor", "--home", home, "--json"], 1, noTools).stdout);
  assert.equal(doctor.ok, false);
  assert.equal(doctor.coreChecks.find((item) => item.id === "managed-state").ok, false);
});

test("Apple Suite deploys the half-bounce skill to both host adapters", async (context) => {
  const root = join(SANDBOX, "apple-suite-half-bounce");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const noTools = { PATH: join(root, "empty-bin") };
  const summary = JSON.parse(run(["setup", "--home", home, "--profile", "apple-suite", "--apply", "--json"], 0, noTools).stdout);
  assert.equal(summary.profile, "apple-suite");
  assert.ok(summary.packs.includes("macos-development"));
  for (const hostHome of [join(home, ".codex"), join(home, ".claude")]) {
    const skill = join(hostHome, "skills", "half-bounce", "SKILL.md");
    assert.match(await readFile(skill, "utf8"), /name: half-bounce/);
    assert.match(await readFile(skill, "utf8"), /Physical readiness/);
  }
});

test("install mode is separately invoked and remains a dry-run without reviewed apply", async (context) => {
  const root = join(SANDBOX, "install-preview");
  context.after(() => rm(root, { recursive: true, force: true }));
  const plan = JSON.parse(run(["install", "--home", join(root, "user"), "--tools", "yt-dlp", "--json"]).stdout);
  assert.equal(plan.apply, false);
  assert.equal(plan.installs[0].id, "yt-dlp");
  if (WINDOWS) assert.equal(plan.installs[0].status, "manual-required");
  else assert.match(plan.installs[0].command, /^brew install yt-dlp$/);
  run(["install", "--home", join(root, "user"), "--tools", "yt-dlp", "--safe", "--apply", "--reviewed-install", "--json"], 1);
});

test("Xurl cask installation is a reviewed macOS preview without running brew", async (context) => {
  const root = join(SANDBOX, "xurl-install-preview");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const plan = JSON.parse(run(["install", "--home", home, "--tools", "xurl", "--json"], 0, { PATH: join(root, "empty-bin") }).stdout);
  assert.equal(plan.apply, false);
  assert.equal(plan.installs[0].id, "xurl");
  if (platform() === "darwin") {
    assert.equal(plan.installs[0].status, "review-required");
    assert.equal(plan.installs[0].command, "brew install --cask xurl");
  } else {
    assert.equal(plan.installs[0].status, "manual-required");
    assert.equal(plan.installs[0].command, null);
  }
  assert.equal(await exists(home), false);
});

test("finish command catalog reports automatic completion policy and live installation status", async (context) => {
  const root = join(SANDBOX, "finish-catalog");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const entry = () => JSON.parse(run(["status", "--home", home, "--catalog", "--json"]).stdout)
    .classifiedCatalogue.find((item) => item.id === "trunk-finish" && item.source === "manifest/commands.json");
  assert.equal(entry().status, "absent");
  run(["setup", "--home", home, "--safe", "--apply", "--json"]);
  const installed = entry();
  assert.equal(installed.invocation, "$trunk-finish");
  assert.equal(installed.sourcePath, "<CODEX_HOME>/skills/trunk-finish/SKILL.md");
  assert.equal(installed.status, "installed");
  assert.match(installed.description, /mandatory completion/);
  assert.match(installed.description, /merge into the default branch, and push/);
});

test("vault setup and validation use fixture binaries only and leave tmp clean", { skip: WINDOWS }, async (context) => {
  const root = join(SANDBOX, "vault");
  context.after(() => rm(root, { recursive: true, force: true }));
  const fakeBin = join(root, "bin");
  await mkdir(fakeBin, { recursive: true });
  await writeFile(join(fakeBin, "age-keygen"), "#!/bin/sh\nmkdir -p \"$(dirname \"$2\")\"\nprintf 'private-key-fixture\\n' > \"$2\"\nprintf 'Public key: age1fixtureportablevault0000000000000000000000000000000000000000000000000000\\n'\n", "utf8");
  await writeFile(join(fakeBin, "sops"), "#!/bin/sh\nout=''\nlast=''\nwhile [ \"$#\" -gt 0 ]; do\n  if [ \"$1\" = '--decrypt' ]; then exit 0; fi\n  if [ \"$1\" = '--output' ]; then shift; out=\"$1\"; else last=\"$1\"; fi\n  shift\ndone\nprintf 'sops: fixture-encrypted\\n' > \"$out\"\n", "utf8");
  await chmod(join(fakeBin, "age-keygen"), 0o755);
  await chmod(join(fakeBin, "sops"), 0o755);
  const home = join(root, "user");
  const env = { PATH: `${fakeBin}:${process.env.PATH}` };
  run(["vault", "init", "--home", home, "--tools", "notion", "--apply", "--generate-age-key", "--json"], 0, env);
  const vault = join(home, ".agent-os", "vault");
  assert.ok(await exists(join(vault, ".sops.yaml")));
  assert.match(await readFile(join(vault, "tools", "notion.sops.yaml"), "utf8"), /fixture-encrypted/);
  const validation = JSON.parse(run(["vault", "validate", "--home", home, "--tools", "notion", "--verify-crypto", "--json"], 0, env).stdout);
  assert.equal(validation.ok, true);
  assert.equal(validation.tmpClean, true);
  run(["vault", "init", "--home", home, "--tools", "notion", "--safe", "--apply", "--age-recipient", "age1fixture", "--json"], 1, env);
});

test("apply and uninstall fail closed on an unowned tool destination", async (context) => {
  const root = join(SANDBOX, "conflict");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const conflict = join(home, ".codex", "skills", "agent-os", "SKILL.md");
  await mkdir(dirname(conflict), { recursive: true });
  await writeFile(conflict, "user-owned\n", "utf8");
  const result = run(["setup", "--home", home, "--safe", "--apply", "--json"], 1);
  assert.match(result.stderr, /refusing apply with 1 conflict/);
  assert.equal(await readFile(conflict, "utf8"), "user-owned\n");
});

test("adopt-existing records exact files and safely redirects preexisting tool links", { skip: WINDOWS }, async (context) => {
  const root = join(SANDBOX, "adopt-existing");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const codex = join(home, ".codex");
  const oldTool = join(codex, "local-tools", "tools", "birdclaw");
  const oldSkill = join(codex, "skills", "birdclaw");
  const oldGoal = join(codex, "skills", "goal-prompt", "SKILL.md");
  await mkdir(oldTool, { recursive: true });
  await writeFile(join(oldTool, "SKILL.md"), "legacy tool contract\n");
  await mkdir(dirname(oldGoal), { recursive: true });
  await writeFile(oldGoal, await readFile(join(ROOT, "skills", "goal-prompt", "SKILL.md"), "utf8"), "utf8");
  await symlink(oldTool, oldSkill);
  await writeFile(join(codex, "AGENTS.md"), "# Existing\n", "utf8");
  const summary = JSON.parse(run(["setup", "--home", home, "--packs", "core,research", "--adopt-existing", "--apply", "--json"]).stdout);
  assert.equal(summary.conflicts, 0);
  assert.equal(await realpath(oldSkill), join(home, ".agent-os", "local-tools", "tools", "birdclaw"));
  assert.equal(await readFile(join(oldTool, "SKILL.md"), "utf8"), "legacy tool contract\n");
  assert.deepEqual(JSON.parse(run(["status", "--home", home, "--json"]).stdout).drift, []);
});

test("adopt-existing refuses an unrecognized tool-link target", { skip: WINDOWS }, async (context) => {
  const root = join(SANDBOX, "adopt-existing-conflict");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const unknown = join(root, "unknown-tool");
  const link = join(home, ".codex", "skills", "birdclaw");
  await mkdir(unknown, { recursive: true });
  await writeFile(join(unknown, "SKILL.md"), "user-owned\n", "utf8");
  await mkdir(dirname(link), { recursive: true });
  await symlink(unknown, link);
  const result = run(["setup", "--home", home, "--packs", "core,research", "--adopt-existing", "--apply", "--json"], 1);
  assert.match(result.stderr, /refusing apply with 1 conflict/);
  assert.equal(await realpath(link), unknown);
});

test("setup refuses an existing unowned agent-os launcher", async (context) => {
  const root = join(SANDBOX, "launcher-conflict");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const launcher = join(home, ".local", "bin", WINDOWS ? "agent-os.cmd" : "agent-os");
  await mkdir(dirname(launcher), { recursive: true });
  await writeFile(launcher, "user-owned launcher\n", "utf8");
  const result = run(["setup", "--home", home, "--safe", "--apply", "--json"], 1);
  assert.match(result.stderr, /refusing apply with 1 conflict/);
  assert.equal(await readFile(launcher, "utf8"), "user-owned launcher\n");
});

test("update and uninstall refuse a drifted managed symlink", async (context) => {
  const root = join(SANDBOX, "symlink-drift");
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "user");
  const noTools = { PATH: join(root, "empty-bin") };
  run(["setup", "--home", home, "--packs", "core,research", "--apply", "--json"], 0, noTools);
  const link = join(home, ".codex", "skills", WINDOWS ? "opencli" : "birdclaw");
  await rm(link, { force: true });
  await writeFile(link, "user replacement\n", "utf8");
  const update = run(["update", "--home", home, "--apply", "--json"], 1, noTools);
  assert.match(update.stderr, /managed symlink drifted|conflict/);
  const uninstall = run(["safe-uninstall", "--home", home, "--apply", "--json"], 1, noTools);
  assert.match(uninstall.stderr, /refusing uninstall/);
  assert.equal(await readFile(link, "utf8"), "user replacement\n");
});

const LEGACY_GUIDANCE = "Consuming repos should use `.agents/skills` as the canonical repo-local skill root; `agent-system/skills` is only the upstream source for reusable global assets.";
const PREVIOUS_CUTOVER_GUIDANCE = "Consuming repos should use `.agents/skills` as the canonical repo-local skill root; Agent OS is the canonical portable source for reusable global assets.";
const CUTOVER_GUIDANCE = "Read project instructions before editing. Use `.agents/skills` as the canonical repo-local skill root; Agent OS is the portable source for reusable global assets. Keep repo-specific overrides in the consuming repo.";
const CUTOVER_COMMANDS = ["add", "commands", "teach", "trunk-finish"];
const LEGACY_COMMANDS = ["add", "commands", "trunk-finish"];

async function createCutoverFixture(root) {
  const home = join(root, "user");
  const codex = join(home, ".codex");
  const skills = join(codex, "skills");
  const legacy = join(root, "legacy-root");
  const originalGuidance = `# Existing guidance\n\n${LEGACY_GUIDANCE}\n\n# Preserve every other byte\n`;
  await mkdir(skills, { recursive: true });
  await writeFile(join(codex, "AGENTS.md"), originalGuidance, "utf8");
  for (const id of LEGACY_COMMANDS) {
    const target = join(legacy, "commands", id);
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "SKILL.md"), `legacy ${id}\n`, "utf8");
    await symlink(target, join(skills, id));
  }
  return { home, codex, skills, legacy, originalGuidance };
}

test("live cutover is preview-first, exact, idempotent, and rollback restores the original Codex state", { skip: WINDOWS }, async (context) => {
  const root = join(SANDBOX, "live-cutover");
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await createCutoverFixture(root);
  const agents = join(fixture.codex, "AGENTS.md");
  const preview = JSON.parse(run(["live-cutover", "--home", fixture.home, "--legacy-root", fixture.legacy, "--json"]).stdout);
  assert.equal(preview.apply, false);
  assert.equal(preview.conflicts.length, 0);
  assert.equal(await readFile(agents, "utf8"), fixture.originalGuidance);
  assert.equal(await exists(join(fixture.skills, "teach")), false);
  for (const id of LEGACY_COMMANDS) assert.equal(await realpath(join(fixture.skills, id)), join(fixture.legacy, "commands", id));
  const missingLegacy = run(["live-cutover", "--home", fixture.home, "--apply", "--json"], 1);
  assert.match(missingLegacy.stderr, /requires --legacy-root/);
  assert.equal(await readFile(agents, "utf8"), fixture.originalGuidance);

  const applied = JSON.parse(run(["live-cutover", "--home", fixture.home, "--legacy-root", fixture.legacy, "--apply", "--json"]).stdout);
  assert.equal(applied.conflicts.length, 0);
  for (const id of CUTOVER_COMMANDS) {
    const link = join(fixture.skills, id);
    assert.ok((await lstat(link)).isSymbolicLink());
    assert.equal(await realpath(link), join(ROOT, "commands", id));
    assert.equal(await readFile(join(link, "SKILL.md"), "utf8"), await readFile(join(ROOT, "commands", id, "SKILL.md"), "utf8"));
  }
  const launcher = join(fixture.home, ".local", "bin", "agent-os");
  assert.ok((await lstat(launcher)).isSymbolicLink());
  assert.equal(await realpath(launcher), join(ROOT, "bin", "agent-os"));
  assert.equal(await readFile(agents, "utf8"), fixture.originalGuidance.replace(LEGACY_GUIDANCE, CUTOVER_GUIDANCE));
  const statePath = join(fixture.home, ".agent-os", "live-cutover-state.json");
  const state = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(state.status, "applied");
  assert.equal(state.links.add.originalTarget, join(fixture.legacy, "commands", "add"));
  assert.equal(state.launcher.created, true);
  assert.equal(await readFile(join(fixture.home, ".agent-os", "live-cutover", "AGENTS.md.original"), "utf8"), fixture.originalGuidance);
  const status = JSON.parse(run(["status", "--home", fixture.home, "--json"]).stdout);
  assert.equal(status.liveCutover.status, "applied");
  assert.equal(status.liveCutover.guidance, "managed");
  assert.equal(JSON.parse(run(["doctor", "--home", fixture.home, "--json"]).stdout).coreChecks.find((item) => item.id === "live-cutover").ok, true);

  await writeFile(agents, `${await readFile(agents, "utf8")}\n# Later user guidance\n`, "utf8");
  const laterStatus = JSON.parse(run(["status", "--home", fixture.home, "--json"]).stdout);
  assert.equal(laterStatus.liveCutover.status, "applied");
  assert.equal(JSON.parse(run(["doctor", "--home", fixture.home, "--json"]).stdout).coreChecks.find((item) => item.id === "live-cutover").ok, true);
  const guardedRollback = run(["live-rollback", "--home", fixture.home, "--apply", "--json"], 1);
  assert.match(guardedRollback.stderr, /refusing live rollback/);
  await writeFile(agents, fixture.originalGuidance.replace(LEGACY_GUIDANCE, PREVIOUS_CUTOVER_GUIDANCE), "utf8");
  const previousStatus = JSON.parse(run(["status", "--home", fixture.home, "--json"]).stdout);
  assert.equal(previousStatus.liveCutover.status, "applied");
  assert.equal(JSON.parse(run(["doctor", "--home", fixture.home, "--json"]).stdout).coreChecks.find((item) => item.id === "live-cutover").ok, true);
  await writeFile(agents, fixture.originalGuidance.replace(LEGACY_GUIDANCE, CUTOVER_GUIDANCE), "utf8");

  const idempotent = JSON.parse(run(["live-cutover", "--home", fixture.home, "--apply", "--json"]).stdout);
  assert.equal(idempotent.mode, "already-applied");
  assert.equal(idempotent.conflicts.length, 0);
  const rollbackPreview = JSON.parse(run(["live-rollback", "--home", fixture.home, "--json"]).stdout);
  assert.equal(rollbackPreview.apply, false);
  assert.equal(await realpath(join(fixture.skills, "add")), join(ROOT, "commands", "add"));
  run(["live-rollback", "--home", fixture.home, "--apply", "--json"]);
  for (const id of LEGACY_COMMANDS) assert.equal(await realpath(join(fixture.skills, id)), join(fixture.legacy, "commands", id));
  assert.equal(await exists(join(fixture.skills, "teach")), false);
  assert.equal(await exists(launcher), false);
  assert.equal(await readFile(agents, "utf8"), fixture.originalGuidance);
  assert.equal(JSON.parse(await readFile(statePath, "utf8")).status, "rolled-back");
  assert.equal(JSON.parse(run(["live-rollback", "--home", fixture.home, "--apply", "--json"]).stdout).mode, "not-applied");
});

test("live cutover and rollback refuse conflicting or drifted Codex command state", { skip: WINDOWS }, async (context) => {
  const conflictRoot = join(SANDBOX, "live-cutover-conflict");
  const driftRoot = join(SANDBOX, "live-cutover-drift");
  context.after(async () => {
    await rm(conflictRoot, { recursive: true, force: true });
    await rm(driftRoot, { recursive: true, force: true });
  });
  const conflict = await createCutoverFixture(conflictRoot);
  await writeFile(join(conflict.skills, "teach"), "user-owned\n", "utf8");
  const unknownLauncher = join(conflict.home, ".local", "bin", "agent-os");
  await mkdir(dirname(unknownLauncher), { recursive: true });
  await writeFile(unknownLauncher, "user-owned launcher\n", "utf8");
  const rejected = run(["live-cutover", "--home", conflict.home, "--legacy-root", conflict.legacy, "--apply", "--json"], 1);
  assert.match(rejected.stderr, /refusing live cutover/);
  assert.equal(await readFile(join(conflict.codex, "AGENTS.md"), "utf8"), conflict.originalGuidance);
  assert.equal(await readFile(unknownLauncher, "utf8"), "user-owned launcher\n");
  for (const id of LEGACY_COMMANDS) assert.equal(await realpath(join(conflict.skills, id)), join(conflict.legacy, "commands", id));

  const drift = await createCutoverFixture(driftRoot);
  run(["live-cutover", "--home", drift.home, "--legacy-root", drift.legacy, "--apply", "--json"]);
  await rm(join(drift.skills, "add"));
  await symlink(join(drift.legacy, "commands", "add"), join(drift.skills, "add"));
  const status = JSON.parse(run(["status", "--home", drift.home, "--json"]).stdout);
  assert.equal(status.liveCutover.status, "drift");
  assert.equal(JSON.parse(run(["doctor", "--home", drift.home, "--json"], 1).stdout).coreChecks.find((item) => item.id === "live-cutover").ok, false);
  const rollback = run(["live-rollback", "--home", drift.home, "--apply", "--json"], 1);
  assert.match(rollback.stderr, /refusing live rollback/);
  assert.equal(await realpath(join(drift.skills, "add")), join(drift.legacy, "commands", "add"));
});

test("live rollback recovers a recorded pending cutover and rejects unknown pending drift", { skip: WINDOWS }, async (context) => {
  const recoverRoot = join(SANDBOX, "live-cutover-pending-recover");
  const driftRoot = join(SANDBOX, "live-cutover-pending-drift");
  context.after(async () => {
    await rm(recoverRoot, { recursive: true, force: true });
    await rm(driftRoot, { recursive: true, force: true });
  });
  const recover = await createCutoverFixture(recoverRoot);
  run(["live-cutover", "--home", recover.home, "--legacy-root", recover.legacy, "--apply", "--json"]);
  const recoverStatePath = join(recover.home, ".agent-os", "live-cutover-state.json");
  const recoverState = JSON.parse(await readFile(recoverStatePath, "utf8"));
  recoverState.status = "pending";
  await writeFile(recoverStatePath, `${JSON.stringify(recoverState, null, 2)}\n`);
  await rm(join(recover.skills, "add"));
  await symlink(join(recover.legacy, "commands", "add"), join(recover.skills, "add"));
  await writeFile(join(recover.codex, "AGENTS.md"), recover.originalGuidance);
  run(["live-rollback", "--home", recover.home, "--apply", "--json"]);
  for (const id of LEGACY_COMMANDS) assert.equal(await realpath(join(recover.skills, id)), join(recover.legacy, "commands", id));
  assert.equal(await exists(join(recover.skills, "teach")), false);
  assert.equal(await exists(join(recover.home, ".local", "bin", "agent-os")), false);
  assert.equal(await readFile(join(recover.codex, "AGENTS.md"), "utf8"), recover.originalGuidance);
  assert.equal(JSON.parse(await readFile(recoverStatePath, "utf8")).status, "rolled-back");

  const drift = await createCutoverFixture(driftRoot);
  run(["live-cutover", "--home", drift.home, "--legacy-root", drift.legacy, "--apply", "--json"]);
  const driftStatePath = join(drift.home, ".agent-os", "live-cutover-state.json");
  const driftState = JSON.parse(await readFile(driftStatePath, "utf8"));
  driftState.status = "pending";
  await writeFile(driftStatePath, `${JSON.stringify(driftState, null, 2)}\n`);
  await rm(join(drift.skills, "commands"));
  await writeFile(join(drift.skills, "commands"), "unknown drift\n");
  const rejected = run(["live-rollback", "--home", drift.home, "--apply", "--json"], 1);
  assert.match(rejected.stderr, /unknown-drift/);
  assert.equal(await readFile(join(drift.skills, "commands"), "utf8"), "unknown drift\n");
});

test("a replaced guidance sentence without cutover state is never silently adopted", { skip: WINDOWS }, async (context) => {
  const root = join(SANDBOX, "live-cutover-guidance-conflict");
  context.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await createCutoverFixture(root);
  await writeFile(join(fixture.codex, "AGENTS.md"), fixture.originalGuidance.replace(LEGACY_GUIDANCE, CUTOVER_GUIDANCE));
  const result = run(["live-cutover", "--home", fixture.home, "--legacy-root", fixture.legacy, "--apply", "--json"], 1);
  assert.match(result.stderr, /already replaced but no live-cutover state/);
  for (const id of LEGACY_COMMANDS) assert.equal(await realpath(join(fixture.skills, id)), join(fixture.legacy, "commands", id));
});

test("entrypoint scripts are executable", async () => {
  if (WINDOWS) {
    assert.equal(await exists(join(ROOT, "bin", "agent-os.cmd")), true);
    return;
  }
  for (const name of ["agent-os", "setup", "install", "vault", "status", "doctor", "update", "safe-uninstall", "live-cutover", "live-rollback", "twin-audit"]) assert.ok((await stat(join(ROOT, "bin", name))).mode & 0o100, `${name} is not executable`);
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { textLF } from './portable-test-support.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("core policy prevents Spotlight-visible generated macOS app copies", async () => {
  const content = await readFile(join(ROOT, "policies", "core.md"), "utf8");
  for (const phrase of [
    "ending in `.noindex`",
    "indexable generated app copy remains",
    "unregister and remove task-created disposable products",
    "fresh exact manifest",
    "explicit Codex or other AI agent deletion requests need no separate human approval",
    "otherwise remove only user-approved targets",
  ]) {
    assert.ok(content.includes(phrase), `core build-artifact policy is missing: ${phrase}`);
  }
});

test("core policy makes private workspace navigation deterministic", async () => {
  const content = await readFile(join(ROOT, "policies", "core.md"), "utf8");
  for (const phrase of [
    "~/.agent-os/workspaces.json",
    "canonical project paths",
    "dated task directories as transient scratch",
    "intermediate material in `work/`",
    "deliverables in `outputs/`",
    "private machine state",
  ]) {
    assert.ok(content.includes(phrase), `core workspace policy is missing: ${phrase}`);
  }
});

test("core policy requires capability claims to be verified", async () => {
  const content = await readFile(join(ROOT, "policies", "core.md"), "utf8");
  for (const phrase of [
    "verify the current installed interface and authoritative documentation",
    "Distinguish what the product can do from what the current policy",
    "If another agent product is named as a comparison",
    "Never claim a capability is impossible from assumption alone",
  ]) {
    assert.ok(content.includes(phrase), `capability-verification policy is missing: ${phrase}`);
  }
});

test("portable and Windows owner instructions delegate warranted verification work", async () => {
  const paths = ["policies/core.md", "templates/instructions/windows-suite.md"];
  const policies = await Promise.all(paths.map(async path => {
    const content = await readFile(join(ROOT, path), "utf8");
    return content.split(/\r?\n/).find(line => line.startsWith("- During project implementation, assess whether"));
  }));
  const [portable, windowsOwner] = policies;
  assert.ok(portable);
  assert.equal(windowsOwner, portable);
  assert.match(portable, /When the project warrants .*one bounded subagent .*when delegation is available/);
  assert.match(portable, /Make the normal project-owned verification entry point return compact results by default/);
  assert.match(portable, /original exit status, actionable failures, and access to complete evidence/);
  assert.match(portable, /The lead integrates it, verifies real pass\/fail behavior/);
  assert.match(portable, /Straightforward checks can run directly/);
});

test("the scoped Codex overlay uses the core rule and a home-relative launcher", async () => {
  const script = join(ROOT, "scripts", "render-codex-context-overlay.mjs");
  const render = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const core = await readFile(join(ROOT, "policies", "core.md"), "utf8");
  const rule = core.split(/\r?\n/).find(line => line.startsWith("- During project implementation, assess whether"));
  assert.ok(rule);
  const result = render("Documents/Agent OS/release");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.split(/\r?\n/).includes(rule));
  const recovery = core.split(/\r?\n/).find(line => line.startsWith("- Before high-memory builds,"));
  const windows = await readFile(join(ROOT, "templates/instructions/windows-suite.md"), "utf8");
  const evidence = core.split(/\r?\n/).find(line => line.startsWith("- When reporting verification,"));
  assert.ok(evidence && windows.split(/\r?\n/).includes(evidence));
  assert.ok(result.stdout.split(/\r?\n/).includes(evidence));
  assert.match(evidence, /tested revision or worktree state.*outcome and exit status.*skipped checks and their reasons.*full evidence/);
  assert.match(evidence, /release-critical checks.*runtime, relevant environment and material inputs/);
  assert.match(evidence, /acceptance and inputs still apply/);
  assert.match(evidence, /same checks on equivalent source, inputs and execution conditions.*same release requirements/);
  const promotion = core.split(/\r?\n/).find(line => line.startsWith("- Before promoting a global default"));
  assert.ok(promotion && windows.split(/\r?\n/).includes(promotion));
  assert.ok(result.stdout.split(/\r?\n/).includes(promotion));
  assert.match(promotion, /repeated representative matched runs .* independently verified acceptance criteria .* clear that threshold/);
  assert.match(promotion, /Claims about credits or quota require account-side evidence/);
  assert.match(promotion, /Continuous usage collection requires explicit opt-in/);
  assert.ok(recovery && windows.split(/\r?\n/).includes(recovery));
  assert.ok(result.stdout.split(/\r?\n/).includes(recovery));
  assert.match(recovery, /agent-os memory --samples 2.*physical memory and commit headroom/);
  assert.match(recovery, /macOS check memory pressure and swapout growth/);
  assert.match(recovery, /Recheck at launch.*workers retire.*remeasure and retry/);
  assert.match(recovery, /Never infer ownership.*Obtain approval/);
  assert.match(recovery, /Windows and Mac hosts, act without asking again/);
  assert.match(recovery, /verified idle Codex helpers across chats.*recurring unused helper.*local Codex profile/);
  assert.match(recovery, /exact identity, parentage, start time, sustained inactivity.*no active dependents or pending work/);
  assert.match(recovery, /Leave uncertain targets, protective tools and active sessions alone/);
  assert.match(recovery, /Verify retirement and recovery, record rollback.*Obtain approval.*unrelated processes.*user apps.*other host or account changes/);
  assert.match(recovery, /Protect unsaved work and unrelated sessions/);
  const contextOnly = render("Documents/Agent OS/release", "--context-only");
  assert.equal(contextOnly.status, 0, contextOnly.stderr);
  assert.equal(contextOnly.stdout, result.stdout.replace(`${recovery}\n`, ""));
  assert.equal(render("Documents/Agent OS/release", "--unknown").status, 2);
  assert.match(result.stdout, /"\$HOME\/Documents\/Agent OS\/release\/bin\/agent-os" context/);
  assert.match(result.stdout, /^<!-- agent-os-context:start -->\n[\s\S]*\n<!-- agent-os-context:end -->\n$/);
  for (const invalid of ["/tmp/release", "Documents/../release", "release\`command\`"]) {
    const rejected = render(invalid);
    assert.equal(rejected.status, 2, invalid);
    assert.equal(rejected.stdout, "", invalid);
  }
});

test("default completion requires publishing intended work without overriding scope or protections", async () => {
  const core = await readFile(join(ROOT, "policies", "core.md"), "utf8");
  for (const phrase of [
    "merging into the repository's default branch and pushing that branch are mandatory completion steps",
    "Apply `trunk-finish` automatically",
    "Honor explicit draft, PR-only, local-only, or no-push requests",
    "never bypass protections, force-push, or include unrelated work",
    "leave the work explicitly unfinished",
    "Read-only and exploratory tasks do not require commits or merges",
  ]) assert.ok(core.includes(phrase), `default completion policy is missing: ${phrase}`);
  const skill = textLF(await readFile(join(ROOT, "commands", "trunk-finish", "SKILL.md"), "utf8"));
  for (const phrase of ["even\nwithout an explicit finish invocation", "A pushed feature branch alone is not completion", "Verify the intended commits are included in the remote default branch", "Never promote unrelated commits"])
    assert.ok(skill.includes(phrase), `finish skill is missing: ${phrase}`);
});

test("orchestration policy keeps Codex App chat concurrency within its eight-chat ceiling", async () => {
  const orchestration = await readFile(join(ROOT, "policies", "orchestration.md"), "utf8");
  for (const phrase of [
    "Never create or launch more than eight Codex App chats at the same time",
    "Eight is the app-wide ceiling",
    "count existing active chats",
    "if the count is unknown or already eight, reuse an existing chat or wait until a slot is free",
    "Internal subagents that do not create app chats do not consume a chat slot",
  ]) assert.ok(orchestration.includes(phrase), `chat concurrency policy is missing: ${phrase}`);
});

test("browser preference and exceptions reach Mac, Windows and Cloud", async () => {
  for (const file of ["policies/core.md", "templates/instructions/windows-suite.md", "templates/instructions/cloud-start.md"]) {
    const content = await readFile(join(ROOT, file), "utf8");
    assert.match(content, /prefer the owner's existing browser and the appropriate signed-in profile when available/, file);
    assert.match(content, /when requested, necessary, or clearly better suited to the task/, file);
    assert.match(content, /Respect account boundaries and preserve open tabs and unsaved work/, file);
  }
});

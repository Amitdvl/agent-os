import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { portablePath } from "./portable-test-support.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

async function install(t) {
  const dir = await mkdtemp(join(tmpdir(), "guided-integrity-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  function cli(command, args = [], expected = 0) {
    const result = spawnSync(process.execPath, [join(root, "bootstrap/cli.mjs"), command,
      "--home", home, "--json", ...args], {
      cwd: root, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, HOME: home, USERPROFILE: home, PATH: join(dir, "empty-bin") },
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected instanceof RegExp ? 1 : expected, command + ": " + (result.stderr || result.stdout));
    if (expected instanceof RegExp) {
      assert.match(result.stderr, expected);
      return;
    }
    return JSON.parse(result.stdout);
  }
  cli("setup", ["--hosts", "codex", "--profile", "guided-portable", "--safe", "--apply"]);
  const instructions = join(home, ".codex", "AGENTS.md");
  const topic = join(dirname(instructions), "agent-os-topics", "implementation.md");
  const ledger = join(home, ".agent-os", "state.json");
  const before = await readFile(ledger);
  assert.deepEqual(cli("status").drift, []);
  const managed = result => result.coreChecks.find(check => check.id === "managed-state").ok;
  async function checkDrift(target, { repairable = false, instructionsAffected = true } = {}) {
    const path = "~/" + portablePath(relative(home, target));
    const matches = row => portablePath(row.path) === path;
    assert.ok(cli("status").drift.some(matches), "status missed drift at " + path);
    assert.equal(managed(cli("doctor", [], 1)), false);
    const plan = cli("update", ["--safe"]);
    if (repairable) assert.deepEqual(plan.operations.filter(row => row.status === "conflict"), []);
    const update = plan.operations.find(matches);
    assert.equal(update?.status, repairable ? "create" : "conflict", path);
    if (instructionsAffected) {
      assert.equal(cli("reconcile-instructions").operations.find(matches)?.status, "conflict", path);
      cli("reconcile-instructions", ["--apply"], /conflict/i);
    }
    if (!repairable) cli("update", ["--safe", "--apply"], /conflict/i);
    assert.deepEqual(await readFile(ledger), before, "drift was adopted");
  }
  return { cli, dir, home, instructions, topic, ledger, checkDrift, managed };
}

for (const variant of ["topic", "instructions", "topic directory", "registry"]) {
  test("identical bytes through a substituted symlink are drift in the guided " + variant, async t => {
    const { dir, home, topic, instructions, checkDrift } = await install(t);
    const directory = variant === "topic directory";
    const registry = join(home, ".agent-os", "local-tools", "registry.json");
    const file = { instructions, registry }[variant] ?? topic;
    const path = directory ? dirname(file) : file;
    const original = await readFile(file);
    const moved = join(dir, "outside-home");
    await rename(path, moved);
    await symlink(moved, path, directory ? "dir" : "file");
    await checkDrift(file, { instructionsAffected: file !== registry });
    assert.equal(await readlink(path), moved);
    assert.deepEqual(await readFile(file), original);
  });
}

test("guided topic edits and directories are preserved, a missing topic can be restored", async t => {
  const { cli, topic, checkDrift, managed } = await install(t);
  const original = await readFile(topic);
  await writeFile(topic, "Local edits\n");
  await checkDrift(topic);
  assert.equal(await readFile(topic, "utf8"), "Local edits\n");
  await rm(topic);
  await mkdir(topic);
  await checkDrift(topic);
  assert.ok((await lstat(topic)).isDirectory());
  await rm(topic, { recursive: true });
  await checkDrift(topic, { repairable: true });
  await assert.rejects(lstat(topic), { code: "ENOENT" });
  cli("update", ["--safe", "--apply"]);
  assert.deepEqual(await readFile(topic), original);
  assert.deepEqual(cli("status").drift, []);
  assert.equal(managed(cli("doctor")), true);
  assert.deepEqual(cli("reconcile-instructions").conflicts, []);
});

test("a declared launcher link still needs a reachable target", { skip: process.platform === "win32" }, async t => {
  const { cli, home, ledger, managed } = await install(t);
  // Model an earlier installation whose source checkout disappears.
  const state = JSON.parse(await readFile(ledger, "utf8"));
  const launcher = state.managed.find(item => item.id === "agent-os:launcher");
  assert.equal(launcher.path, join(home, ".local", "bin", "agent-os"));
  const target = join(home, "previous-checkout", "bin", "agent-os");
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, "fixture");
  launcher.linkTarget = relative(dirname(launcher.path), target);
  await rm(launcher.path);
  await symlink(launcher.linkTarget, launcher.path);
  await writeFile(ledger, JSON.stringify(state));
  assert.deepEqual(cli("status").drift, []);
  await rm(target);
  const { drift } = cli("status");
  assert.ok(drift.some(item => portablePath(item.path) === "~/.local/bin/agent-os" && item.status === "broken-target"));
  assert.equal(managed(cli("doctor", [], 1)), false);
});

test("an identical symlinked ledger cannot establish ownership", async t => {
  const { cli, dir, ledger } = await install(t);
  const before = await readFile(ledger);
  const moved = join(dir, "outside-home.json");
  await rename(ledger, moved);
  await symlink(moved, ledger, "file");
  for (const command of ["status", "doctor", "reconcile-instructions", "update"]) {
    cli(command, command === "update" ? ["--safe", "--apply"] : [], /ledger.*regular file|symlink.*ledger/i);
  }
  assert.equal(await readlink(ledger), moved);
  assert.deepEqual(await readFile(moved), before);
});

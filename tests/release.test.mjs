import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readlink, realpath, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS = platform() === "win32";
const MANUAL_PREFIX = "# My host instructions\n\nKeep these machine-local notes.\n\n";
const MANUAL_SUFFIX = "\n\n# Private appendix\n\nKeep this too.\n";
let fixtureRoot;
let candidate;
let revision;

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 30_000 });
  assert.ifError(result.error);
  return result;
}

function git(cwd, ...args) {
  const result = run("git", ["-c", "core.autocrlf=false", "-c", "user.name=Release Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], cwd);
  assert.equal(result.status, 0, `git ${args.join(" ")} failed\n${result.stderr}`);
  return result.stdout;
}

function cli(checkout, home, ...args) {
  return run(process.execPath, [join(checkout, "bootstrap", "cli.mjs"), ...args, "--home", home, "--json"], checkout);
}

function jsonSuccess(result) {
  assert.equal(result.status, 0, `CLI failed\n${result.stdout}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function rejected(result, reason) {
  assert.notEqual(result.status, 0, `CLI unexpectedly succeeded\n${result.stdout}`);
  assert.match(`${result.stderr}\n${result.stdout}`, reason);
}

function release(home, ...args) {
  return cli(candidate, home, "release", "--revision", revision, ...args);
}

function preview(home, ...args) {
  return jsonSuccess(release(home, ...args));
}

async function disposableHome(context, name) {
  const directory = await mkdtemp(join(fixtureRoot, name));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, "home");
}

function ledger(home) {
  return join(home, ".agent-os", "state.json");
}

function instructions(home) {
  return join(home, ".codex", "AGENTS.md");
}

function receipts(home) {
  return readdir(join(home, ".agent-os", "releases")).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

async function setup(home, checkout = candidate) {
  const path = instructions(home);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, MANUAL_PREFIX);
  jsonSuccess(cli(checkout, home, "setup", "--safe", "--hosts", "codex", "--apply", "--adopt-existing"));
  return path;
}

test.before(async () => {
  fixtureRoot = await mkdtemp(join(await realpath(tmpdir()), "agent-os-release-"));
  candidate = join(fixtureRoot, "candidate");
  git(fixtureRoot, "clone", "--no-checkout", "--quiet", ROOT, candidate);
  git(candidate, "checkout", "--detach", git(ROOT, "rev-parse", "HEAD").trim());
  const changedFiles = new Set(git(ROOT, "ls-files", "-m", "-o", "--exclude-standard", "-z").split("\0"));
  for (const file of changedFiles) {
    if (!/^(bootstrap|scripts|manifest|policies|profiles|commands|skills|templates)\//.test(file) && file !== "package.json") continue;
    const destination = join(candidate, file);
    await mkdir(dirname(destination), { recursive: true });
    try {
      await cp(join(ROOT, file), destination, { force: true });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await rm(destination, { force: true });
    }
  }
  git(candidate, "add", "--all");
  git(candidate, "commit", "--allow-empty", "--quiet", "-m", "Snapshot current release implementation");
  revision = git(candidate, "rev-parse", "HEAD").trim();
});

test.after(async () => {
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
});

test("release preview performs no installation and only its exact digest can promote the pinned source", async (context) => {
  const home = await disposableHome(context, "approve-");
  const flags = ["--safe", "--hosts", "codex"];
  const plan = preview(home, ...flags);
  assert.equal(plan.revision, revision);
  assert.equal(plan.conflicts, 0);
  assert.match(plan.planDigest, /^[a-f0-9]{64}$/);
  assert.equal(preview(home, ...flags).planDigest, plan.planDigest);
  await assert.rejects(readFile(instructions(home)), { code: "ENOENT" });
  await assert.rejects(readFile(ledger(home)), { code: "ENOENT" });
  assert.deepEqual(await receipts(home), []);
  await assert.rejects(readdir(home), { code: "ENOENT" });

  rejected(release(home, ...flags, "--apply"), /plan.digest|preview/i);
  rejected(release(home, ...flags, "--apply", "--plan-digest", "0".repeat(64)), /plan.digest|preview/i);
  await assert.rejects(readFile(instructions(home)), { code: "ENOENT" });
  await assert.rejects(readFile(ledger(home)), { code: "ENOENT" });
  assert.deepEqual(await receipts(home), []);

  jsonSuccess(release(home, ...flags, "--apply", "--plan-digest", plan.planDigest));
  const installed = JSON.parse(await readFile(ledger(home), "utf8"));
  assert.equal(installed.release.revision, revision);
  assert.equal(installed.release.planDigest, plan.planDigest);
  assert.ok(Number.isFinite(Date.parse(installed.release.promotedAt)));
  const receiptNames = await receipts(home);
  assert.ok(receiptNames.length > 0);
  const receiptText = (await Promise.all(receiptNames.map((name) => readFile(join(home, ".agent-os", "releases", name), "utf8")))).join("\n");
  assert.ok(receiptText.includes(revision));
  assert.ok(receiptText.includes(plan.planDigest));
  const report = run(process.execPath, [join(candidate, "scripts", "release-report.mjs"), "--checkout", candidate, "--home", home], candidate);
  const inspected = JSON.parse(report.stdout);
  assert.equal(inspected.ledger.receipt.status, "verified", report.stdout);
  const cutover = join(home, ".agent-os", "live-cutover-state.json");
  const preservedCutover = '{"status":"applied","links":{}}';
  await writeFile(cutover, preservedCutover);
  assert.equal(jsonSuccess(cli(candidate, home, "doctor")).coreChecks.find(({ id }) => id === "live-cutover").detail, "superseded-by-release");
  rejected(cli(candidate, home, "live-rollback", "--apply"), /superseded/i);
  rejected(cli(candidate, home, "live-cutover", "--apply"), /superseded/i);
  assert.equal(await readFile(cutover, "utf8"), preservedCutover);
  assert.match(await readFile(instructions(home), "utf8"), /<!-- agent-os:start profile=/);
  assert.deepEqual(jsonSuccess(cli(candidate, home, "status")).drift, []);
});

test("release rejects a different revision and source changes before installing anything", async (context) => {
  const home = await disposableHome(context, "source-");
  const flags = ["--safe", "--hosts", "codex"];
  const plan = preview(home, ...flags);
  rejected(cli(candidate, home, "release", "--revision", "0".repeat(40), ...flags, "--apply", "--plan-digest", plan.planDigest), /revision|commit|HEAD/i);

  const file = join(candidate, "README.md");
  const original = await readFile(file);
  try {
    await writeFile(file, "Tracked source drift in the release fixture.\n");
    rejected(release(home, ...flags, "--apply", "--plan-digest", plan.planDigest), /dirty|clean|source/i);
  } finally {
    await writeFile(file, original);
  }
  const extra = join(candidate, "untracked-release-fixture.txt");
  try {
    await writeFile(extra, "Untracked source drift in the release fixture.\n");
    rejected(release(home, ...flags, "--apply", "--plan-digest", plan.planDigest), /dirty|clean|source/i);
  } finally {
    await rm(extra, { force: true });
  }
  assert.equal(preview(home, ...flags).planDigest, plan.planDigest);
  await assert.rejects(readFile(instructions(home)), { code: "ENOENT" });
  await assert.rejects(readFile(ledger(home)), { code: "ENOENT" });
  assert.deepEqual(await receipts(home), []);
});

test("release blocks unapproved instructions drift and rechecks the exact preview before preserving host text", async (context) => {
  const home = await disposableHome(context, "instruction-");
  const path = await setup(home);
  const generated = await readFile(path, "utf8");
  assert.ok(generated.startsWith(MANUAL_PREFIX.trimEnd()));
  const originalLedger = await readFile(ledger(home), "utf8");
  const drifted = generated.replace("<!-- agent-os:end -->", "\nLocal policy changed inside the managed block.\n\n<!-- agent-os:end -->").trimEnd() + MANUAL_SUFFIX;
  assert.notEqual(drifted, generated);
  assert.ok(drifted.includes("Local policy changed inside"));
  await writeFile(path, drifted);

  const blocked = preview(home);
  assert.ok(blocked.conflicts > 0);
  assert.ok(blocked.operations.some((operation) => operation.id === "codex:instructions" && operation.status === "conflict"));
  rejected(release(home, "--apply", "--plan-digest", blocked.planDigest), /conflict|drift/i);
  assert.equal(await readFile(path, "utf8"), drifted);
  assert.equal(await readFile(ledger(home), "utf8"), originalLedger);
  assert.deepEqual(await receipts(home), []);

  const flags = ["--accept-instruction-drift"];
  const approved = preview(home, ...flags);
  assert.equal(approved.conflicts, 0);
  const laterEdit = drifted.replace("Keep this too.", "Keep the later edit too.");
  await writeFile(path, laterEdit);
  rejected(release(home, ...flags, "--apply", "--plan-digest", approved.planDigest), /plan.digest|preview/i);
  assert.equal(await readFile(path, "utf8"), laterEdit);
  assert.equal(await readFile(ledger(home), "utf8"), originalLedger);
  assert.deepEqual(await receipts(home), []);

  const revised = preview(home, ...flags);
  assert.notEqual(revised.planDigest, approved.planDigest);
  jsonSuccess(release(home, ...flags, "--apply", "--plan-digest", revised.planDigest));
  const after = await readFile(path, "utf8");
  assert.equal(after, laterEdit.replace("\nLocal policy changed inside the managed block.\n\n", ""));
  assert.deepEqual(jsonSuccess(cli(candidate, home, "status")).drift, []);
});

test("release moves an owned checkout link and refuses an intervening redirect", { skip: WINDOWS }, async (context) => {
  const home = await disposableHome(context, "links-");
  const legacyCheckout = join(fixtureRoot, "legacy");
  git(fixtureRoot, "clone", "--no-checkout", "--quiet", ROOT, legacyCheckout);
  git(legacyCheckout, "checkout", "--detach", git(ROOT, "rev-parse", "HEAD").trim());
  const discovery = join(home, ".codex", "skills", "open-brief");
  const legacyPackage = join(legacyCheckout, "skills", "open-brief");
  await mkdir(dirname(discovery), { recursive: true });
  await symlink(legacyPackage, discovery, "dir");
  await setup(home, legacyCheckout);
  assert.equal(await readlink(discovery), legacyPackage);
  const oldLedger = await readFile(ledger(home), "utf8");

  const original = preview(home);
  assert.equal(original.conflicts, 0);
  const other = join(fixtureRoot, "unknown", "skills", "open-brief");
  await mkdir(other, { recursive: true });
  await rm(discovery);
  await symlink(other, discovery, "dir");
  const conflicted = preview(home);
  assert.ok(conflicted.conflicts > 0);
  rejected(release(home, "--apply", "--plan-digest", original.planDigest), /plan.digest|preview|conflict|drift/i);
  assert.equal(await readlink(discovery), other);
  assert.equal(await readFile(ledger(home), "utf8"), oldLedger);
  assert.deepEqual(await receipts(home), []);

  await rm(discovery);
  await symlink(legacyPackage, discovery, "dir");
  const restored = preview(home);
  assert.equal(restored.planDigest, original.planDigest);
  jsonSuccess(release(home, "--apply", "--plan-digest", restored.planDigest));
  assert.equal(await realpath(discovery), join(candidate, "skills", "open-brief"));
  assert.deepEqual(jsonSuccess(cli(candidate, home, "status")).drift, []);
});

test("release can explicitly hand off drifted unselected ownership without changing its files", async (context) => {
  const home = await disposableHome(context, "handoff-");
  jsonSuccess(cli(candidate, home, "setup", "--safe", "--hosts", "codex,claude-code", "--apply"));
  const claudePath = join(home, ".claude", "CLAUDE.md");
  const claudeDrift = (await readFile(claudePath, "utf8")).replace("<!-- agent-os:end -->", "Claude-only policy.\n<!-- agent-os:end -->");
  await writeFile(claudePath, claudeDrift);
  const stateBefore = await readFile(ledger(home), "utf8");
  const claudeRecord = JSON.parse(stateBefore).managed.find(({ id }) => id === "claude-code:instructions");
  assert.ok(claudeRecord);
  const scope = ["--hosts", "codex"];

  const blocked = preview(home, ...scope);
  assert.deepEqual(blocked.retainedDrift.map(({ id }) => id), [claudeRecord.id]);
  rejected(release(home, ...scope, "--apply", "--plan-digest", blocked.planDigest), /conflict|drift/i);
  rejected(release(home, ...scope, "--handoff-unselected", "codex:instructions"), /unselected ledger record/i);
  assert.equal(await readFile(ledger(home), "utf8"), stateBefore);
  assert.equal(await readFile(claudePath, "utf8"), claudeDrift);
  assert.deepEqual(await receipts(home), []);

  const flags = [...scope, "--handoff-unselected", claudeRecord.id];
  const approved = preview(home, ...flags);
  assert.equal(approved.conflicts, 0);
  assert.deepEqual(approved.retainedDrift, []);
  const applied = jsonSuccess(release(home, ...flags, "--apply", "--plan-digest", approved.planDigest));
  assert.equal(applied.verified, true);
  assert.equal(await readFile(claudePath, "utf8"), claudeDrift);
  const installed = JSON.parse(await readFile(ledger(home), "utf8"));
  assert.equal(installed.managed.some(({ id }) => id === claudeRecord.id), false);
  const receipt = JSON.parse(await readFile(join(home, ".agent-os", applied.receipt), "utf8"));
  assert.equal(receipt.status, "verified");
  assert.deepEqual(receipt.handedOff, [claudeRecord]);
});

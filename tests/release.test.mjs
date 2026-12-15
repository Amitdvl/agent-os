import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readlink, realpath, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS = platform() === "win32";
const MANUAL_PREFIX = "# My host instructions\n\nKeep these machine-local notes.\n\n";
const MANUAL_SUFFIX = "\n\n# Private appendix\n\nKeep this too.\n";
const WINDOWS_CONTRACT = "manifest/host-contracts/windows-suite.json";
const HISTORICAL_SUFFIX = "\n\nHistorical fixture owner suffix awaiting the reviewed source.\n";
let fixtureRoot;
let candidate;
let revision;
let legacyWindows;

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

async function matchingWindowsHome(context, name) {
  if (!legacyWindows) {
    legacyWindows = join(fixtureRoot, "legacy-windows");
    git(fixtureRoot, "clone", "--quiet", candidate, legacyWindows);
    const suffix = join(legacyWindows, "templates", "instructions", "windows-owner-suffix.md");
    await writeFile(suffix, (await readFile(suffix, "utf8")).trimEnd() + HISTORICAL_SUFFIX);
    git(legacyWindows, "add", "--all");
    git(legacyWindows, "commit", "--quiet", "-m", "Historical Windows owner suffix fixture");
  }
  const home = await disposableHome(context, name);
  const flags = ["--hosts", "codex", "--host-contract", WINDOWS_CONTRACT];
  jsonSuccess(cli(legacyWindows, home, "setup", ...flags, "--apply"));
  const path = instructions(home);
  const historical = await readFile(path, "utf8");
  assert.ok(historical.endsWith(HISTORICAL_SUFFIX));
  const matching = historical.slice(0, -HISTORICAL_SUFFIX.length) + "\n";
  // Reproduce the incident: a direct owner edit already matches the new source,
  // while the ledger and Windows launcher still belong to the prior checkout.
  await writeFile(path, matching);
  await utimes(path, new Date("2001-02-03T04:05:06Z"), new Date("2001-02-03T04:05:06Z"));
  const launcher = join(home, ".local", "bin", "agent-os.cmd");
  assert.ok((await readFile(launcher, "utf8")).includes(join(legacyWindows, "bootstrap", "cli.mjs")));
  const protectedPaths = [join(home, ".agent-os", "config.json"), join(home, ".codex", "config.toml"), join(home, ".codex", "rules", "agent-os.rules"), join(home, ".claude", "CLAUDE.md"), join(home, ".codex", "skills", "private-fixture", "SKILL.md")];
  for (const protectedPath of protectedPaths) {
    await mkdir(dirname(protectedPath), { recursive: true });
    await writeFile(protectedPath, protectedPath.endsWith("config.json") ? '{"privateFixture":"preserve"}\n' : "Private fixture bytes must survive.\n");
  }
  const protectedBytes = await Promise.all(protectedPaths.map(file => readFile(file)));
  return { home, path, matching, flags, launcher, stateBefore: await readFile(ledger(home)), launcherBefore: await readFile(launcher), mtimeBefore: (await stat(path)).mtimeMs, assertProtected: async () => {
    assert.deepEqual(await Promise.all(protectedPaths.map(file => readFile(file))), protectedBytes);
  } };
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
  const localReport = run(process.execPath, [join(candidate, "scripts", "release-report.mjs"), "--checkout", candidate, "--home", home, "--skip-upstream"], candidate);
  assert.equal(localReport.status, 0, localReport.stderr);
  const localInspection = JSON.parse(localReport.stdout);
  assert.equal(localInspection.upstream.revision, null);
  assert.ok(!localInspection.issues.some(issue => issue.code === "upstream-unverified"));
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

test("Windows release explicitly adopts matching owner instructions without rewriting them and switches the launcher", { skip: !WINDOWS }, async (context) => {
  const f = await matchingWindowsHome(context, "windows-adopt-");
  const before = JSON.parse(f.stateBefore);
  const priorRecord = before.managed.find(({ id }) => id === "codex:instructions");
  assert.equal(priorRecord.kind, "file");
  const matchingHash = createHash("sha256").update(f.matching).digest("hex");
  assert.notEqual(priorRecord.hash, matchingHash);

  for (const flags of [f.flags, [...f.flags, "--adopt-existing"]]) {
    const blocked = preview(f.home, ...flags);
    assert.ok(blocked.conflicts > 0);
    assert.equal(blocked.operations.find(({ id }) => id === "codex:instructions").status, "conflict");
    rejected(release(f.home, ...flags, "--apply", "--plan-digest", blocked.planDigest), /conflict|drift/i);
    assert.deepEqual(await readFile(ledger(f.home)), f.stateBefore);
    assert.deepEqual(await readFile(f.launcher), f.launcherBefore);
    assert.equal(await readFile(f.path, "utf8"), f.matching);
    assert.equal((await stat(f.path)).mtimeMs, f.mtimeBefore);
    assert.deepEqual(await receipts(f.home), []);
    await f.assertProtected();
  }

  const flags = [...f.flags, "--adopt-matching-instructions"];
  const approved = preview(f.home, ...flags);
  assert.equal(approved.conflicts, 0);
  assert.equal(approved.operations.find(({ id }) => id === "codex:instructions").status, "adopt-matching-instructions");
  assert.equal(approved.operations.find(({ id }) => id === "agent-os:launcher").status, "update");
  assert.equal(preview(f.home, ...flags).planDigest, approved.planDigest);
  assert.deepEqual(await readFile(ledger(f.home)), f.stateBefore, "preview must not adopt ownership");
  assert.deepEqual(await readFile(f.launcher), f.launcherBefore, "preview must not switch the launcher");
  assert.deepEqual(await receipts(f.home), []);

  const applied = jsonSuccess(release(f.home, ...flags, "--apply", "--plan-digest", approved.planDigest));
  assert.equal(applied.verified, true);
  assert.equal(await readFile(f.path, "utf8"), f.matching);
  assert.equal((await stat(f.path)).mtimeMs, f.mtimeBefore, "adoption must preserve AGENTS.md mtime");
  const installed = JSON.parse(await readFile(ledger(f.home), "utf8"));
  assert.deepEqual(installed.managed.find(({ id }) => id === priorRecord.id), { ...priorRecord, hash: matchingHash });
  assert.equal(installed.release.revision, revision);
  assert.equal(installed.release.planDigest, approved.planDigest);
  const launcher = await readFile(f.launcher, "utf8");
  assert.ok(launcher.includes(join(candidate, "bootstrap", "cli.mjs")));
  assert.ok(!launcher.includes(join(legacyWindows, "bootstrap", "cli.mjs")));
  const receipt = JSON.parse(await readFile(join(f.home, ".agent-os", applied.receipt), "utf8"));
  assert.equal(receipt.status, "verified");
  assert.equal(receipt.revision, revision);
  assert.equal(receipt.planDigest, approved.planDigest);
  const adopted = receipt.targets.find(({ id }) => id === priorRecord.id);
  assert.equal(adopted.status, "adopt-matching-instructions");
  assert.equal(adopted.before, matchingHash);
  assert.equal(adopted.after, matchingHash);
  await f.assertProtected();

  const native = jsonSuccess(cli(candidate, f.home, "update"));
  assert.equal(native.conflicts, 0);
  assert.ok(native.operations.every(({ status }) => status === "unchanged"));
  assert.ok(preview(f.home, ...f.flags).operations.every(({ status }) => status === "unchanged"));
  assert.deepEqual(jsonSuccess(cli(candidate, f.home, "status")).drift, []);
});

test("Windows matching-instructions release rejects differing bytes and an edit after preview without moving ownership or launcher", { skip: !WINDOWS }, async (context) => {
  const f = await matchingWindowsHome(context, "windows-adopt-drift-");
  const flags = [...f.flags, "--adopt-matching-instructions"];
  const approved = preview(f.home, ...flags);
  const changed = f.matching + "\nUnreviewed private owner appendix.\n";
  await writeFile(f.path, changed);
  rejected(release(f.home, ...flags), /match|drift|instruction/i);
  rejected(release(f.home, ...flags, "--apply", "--plan-digest", approved.planDigest), /match|drift|instruction|preview|digest/i);
  assert.equal(await readFile(f.path, "utf8"), changed);
  assert.deepEqual(await readFile(ledger(f.home)), f.stateBefore);
  assert.deepEqual(await readFile(f.launcher), f.launcherBefore);
  assert.deepEqual(await receipts(f.home), []);
  await f.assertProtected();
});

test("Windows matching-instructions adoption requires exact owned file and literal manual-release opt-in", { skip: !WINDOWS }, async (context) => {
  const f = await matchingWindowsHome(context, "windows-adopt-scope-");
  const flag = "--adopt-matching-instructions";
  for (const args of [
    ["release", "--revision", revision, ...f.flags, flag, "--supervised"],
    ["release", "--revision", revision, ...f.flags, flag, "--supervised", "--apply", "--plan-digest", "0".repeat(64)],
    ["release", "--revision", revision, ...f.flags, `${flag}=true`],
    ["release", "--revision", revision, "--hosts", "codex", flag],
    ["update", ...f.flags, flag],
    ["update", ...f.flags, flag, "--apply"],
  ]) {
    rejected(cli(candidate, f.home, ...args), /manual|release|literal|boolean|host.contract|override|adopt|supervised/i);
    assert.deepEqual(await readFile(ledger(f.home)), f.stateBefore);
    assert.deepEqual(await readFile(f.launcher), f.launcherBefore);
    assert.equal(await readFile(f.path, "utf8"), f.matching);
    assert.equal((await stat(f.path)).mtimeMs, f.mtimeBefore);
    assert.deepEqual(await receipts(f.home), []);
  }

  for (const ownership of ["missing", "managed-block"]) {
    const state = JSON.parse(f.stateBefore);
    const record = state.managed.find(({ id }) => id === "codex:instructions");
    if (ownership === "missing") state.managed = state.managed.filter(item => item !== record);
    else record.kind = "managed-block";
    await writeFile(ledger(f.home), JSON.stringify(state));
    const changedLedger = await readFile(ledger(f.home));
    rejected(release(f.home, ...f.flags, flag), /owned|ledger|instruction|file|drift/i);
    assert.deepEqual(await readFile(ledger(f.home)), changedLedger);
    assert.deepEqual(await readFile(f.launcher), f.launcherBefore);
    assert.equal(await readFile(f.path, "utf8"), f.matching);
    assert.equal((await stat(f.path)).mtimeMs, f.mtimeBefore);
    assert.deepEqual(await receipts(f.home), []);
  }
  await f.assertProtected();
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

test("guided release switches and restores a full profile without losing private instructions", async (context) => {
  const home = await disposableHome(context, "guided-");
  const path = await setup(home);
  const original = await readFile(path, "utf8");
  const previous = JSON.parse(await readFile(ledger(home), "utf8")).profile;
  const topic = join(dirname(path), "agent-os-topics", "maintenance.md");
  for (const profile of ["guided-portable", previous]) {
    const flags = ["--profile", profile, "--hosts", "codex"];
    const plan = preview(home, ...flags);
    assert.equal(plan.conflicts, 0);
    const promoted = jsonSuccess(release(home, ...flags, "--apply", "--plan-digest", plan.planDigest));
    assert.equal(promoted.verified, true);
    const status = jsonSuccess(cli(candidate, home, "status"));
    assert.equal(status.profile, profile);
    assert.deepEqual(status.drift, []);
    if (profile === "guided-portable") {
      const guided = await readFile(path, "utf8");
      assert.ok(guided.startsWith(MANUAL_PREFIX));
      assert.ok(guided.includes("agent-os-topics/ID.md"));
      assert.match(await readFile(topic, "utf8"), /# Twin Synchronization/);
    }
  }
  assert.equal(await readFile(path, "utf8"), original);
});

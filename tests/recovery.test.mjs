import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyTransaction, recoverRelease, withReleaseLock } from "../bootstrap/recovery.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const win = process.platform === "win32";

async function fixture(t) {
  const userHome = await mkdtemp(join(await realpath(tmpdir()), "agent-os-rollback-"));
  t.after(() => rm(userHome, { recursive: true, force: true }));
  const stateDir = join(userHome, ".agent-os");
  const statePath = join(stateDir, "state.json");
  const plan = [
    { id: "policy", kind: "file", path: join(userHome, "policy"), status: "update", current: "old\r\n", next: "new\n" },
    { id: "launcher", kind: "file", path: join(userHome, "launcher"), status: "update", current: "previous", next: "candidate" },
  ];
  await mkdir(stateDir);
  for (const entry of plan) await writeFile(entry.path, entry.current);
  if (!win) {
    await chmod(plan[0].path, 0o640);
    const path = join(userHome, "link");
    await symlink("./policy", path);
    plan.splice(1, 0, { id: "link", kind: "symlink", path, status: "update", currentTarget: "./policy", linkTarget: "./launcher" });
  }
  for (const item of plan) if (item.kind === "file") item.mode = (await lstat(item.path)).mode & 0o777;
  const previousState = { managed: plan.map(({ id, path, kind }) => ({ id, path, kind })) };
  const ledger = JSON.stringify(previousState) + "\r\n";
  await writeFile(statePath, ledger);
  const ctx = { userHome, stateDir, statePath, previousState, symlinkAncestor: async () => null };
  const receipt = { schema: 1, backupId: randomUUID(), revision: "a".repeat(40), planDigest: "b".repeat(64), status: "started" };
  const name = receipt.backupId + ".json";
  async function restored() {
    assert.equal(await readFile(statePath, "utf8"), ledger);
    for (const item of plan) {
      if (item.kind === "file") assert.equal(await readFile(item.path, "utf8"), item.current);
      else assert.equal(await readlink(item.path), item.currentTarget);
    }
    if (!win) assert.equal((await lstat(plan[0].path)).mode & 0o777, 0o640);
  }
  return { ctx, plan, receipt, name, restored };
}

function run(cmd, args, expected = 0) {
  const res = spawnSync(cmd, args, { encoding: "utf8", timeout: 30000 });
  assert.ifError(res.error);
  assert.equal(res.status, expected, res.stderr + res.stdout);
  return res.stdout;
}
function cli(home, args, code) {
  return run(process.execPath, [join(root, "bootstrap/cli.mjs"), ...args, "--home", home, "--json"], code);
}

test("process death before and after every managed write allows exact, idempotent recovery", async t => {
  const module = new URL("../bootstrap/recovery.mjs", import.meta.url).href;
  for (const step of ["before", "after"]) {
    for (const id of ["policy", ...win ? [] : ["link"], "launcher", "ledger"]) {
      const { ctx, plan, receipt, name, restored } = await fixture(t);
      const script = [
        "import { applyTransaction, withReleaseLock } from " + JSON.stringify(module) + ";",
        "const { ctx, plan, receipt, name, step, id } = " + JSON.stringify({ ctx, plan, receipt, name, step, id }) + ";",
        "ctx.symlinkAncestor = async () => null;",
        "await withReleaseLock(ctx, name, false, () => applyTransaction(ctx, plan, structuredClone(ctx.previousState), receipt,",
        "() => {}, (point, target) => { if (point === step && target === id) process.exit(91); }));",
      ].join("\n");
      run(process.execPath, ["--input-type=module", "-e", script], 91);
      const args = ["recover-release", "--receipt", name];
      assert.equal(JSON.parse(cli(ctx.userHome, args)).status, "ready");
      assert.equal(JSON.parse(cli(ctx.userHome, [...args, "--apply"])).status, "rolled-back");
      await restored();
      assert.deepEqual((await recoverRelease(ctx, name, true)).restore, []);
    }
  }
});

test("failed acceptance and interrupted write roll back automatically", async t => {
  for (const stage of ["verify", "disk"]) {
    const { ctx, plan, receipt, restored } = await fixture(t);
    const fail = () => { throw new Error(stage); };
    await assert.rejects(applyTransaction(ctx, plan, structuredClone(ctx.previousState), receipt, fail,
      point => { if (stage === "disk" && point === "after") fail(); }), /rolled-back/);
    await restored();
  }
});

test("a third value, concurrent writer or altered journal cannot authorize restore", async t => {
  const { ctx, plan, receipt, name } = await fixture(t);
  const args = ["recover-release", "--receipt", name, "--apply"];
  await applyTransaction(ctx, plan, structuredClone(ctx.previousState), receipt, () => {});
  await withReleaseLock(ctx, name, false, async () => {
    cli(ctx.userHome, args, 1);
  });
  await writeFile(plan[0].path, "manual edit");
  assert.deepEqual(JSON.parse(cli(ctx.userHome, args, 1)).conflicts, ["policy"]);
  assert.equal(await readFile(plan[0].path, "utf8"), "manual edit");
  assert.equal(await readFile(plan.at(-1).path, "utf8"), "candidate");
  cli(ctx.userHome, ["recover-release", "--receipt", "../state.json", "--apply"], 1);
  const journal = join(ctx.stateDir, "backups", receipt.backupId, "transaction.json");
  await writeFile(journal, "{}");
  await assert.rejects(recoverRelease(ctx, name, true), /journal hash/);
});

test("pinned CLI renders a detached data checkout and recovers without the candidate", async t => {
  const { ctx } = await fixture(t);
  const home = join(ctx.userHome, "home");
  const candidate = resolve(ctx.userHome, "candidate");
  run("git", ["clone", "--quiet", "--no-checkout", root, candidate]);
  const revision = run("git", ["-C", root, "rev-parse", "HEAD"]).trim();
  run("git", ["-C", candidate, "checkout", "--detach", revision]);
  cli(home, ["setup", "--safe", "--hosts", "codex", "--apply"]);
  const ledgerPath = join(home, ".agent-os", "state.json");
  const ledger = await readFile(ledgerPath);
  const launcher = join(home, ".local/bin", win ? "agent-os.cmd" : "agent-os");
  const original = win ? await readFile(launcher, "utf8") : await readlink(launcher);
  const id = randomUUID();
  const args = ["release", "--supervised", "--source-root", candidate, "--revision", revision];
  const preview = JSON.parse(cli(home, args));
  const approved = [...args, "--apply", "--transaction-id", id, "--plan-digest", preview.planDigest];
  const result = JSON.parse(cli(home, approved));
  assert.equal(JSON.parse(cli(home, args)).operations.every(item => item.status === "unchanged"), true);
  assert.equal(result.receipt, "releases/" + id + ".json");
  assert.notEqual(win ? await readFile(launcher, "utf8") : await readlink(launcher), original);
  await rm(candidate, { recursive: true, force: true });
  cli(home, ["recover-release", "--receipt", id + ".json", "--apply"]);
  assert.deepEqual(await readFile(ledgerPath), ledger);
  assert.equal(win ? await readFile(launcher, "utf8") : await readlink(launcher), original);
});

test("a redirected backup directory cannot supply a recovery journal", async t => {
  const { ctx, plan, receipt, name } = await fixture(t);
  const backup = join(ctx.stateDir, "backups");
  const redirected = join(ctx.userHome, "other");
  await applyTransaction(ctx, plan, structuredClone(ctx.previousState), receipt, () => {});
  await rename(backup, redirected);
  await symlink(redirected, backup, win ? "junction" : "dir");
  cli(ctx.userHome, ["recover-release", "--receipt", name, "--apply"], 1);
  assert.equal(await readFile(plan[0].path, "utf8"), "new\n");
});

test("a changed symlink or mode blocks the entire restore", { skip: win }, async t => {
  const { ctx, plan, receipt, name } = await fixture(t);
  await applyTransaction(ctx, plan, structuredClone(ctx.previousState), receipt, () => {});
  await rm(plan[1].path);
  await symlink("external", plan[1].path);
  await chmod(plan[0].path, 0o600);
  const result = await recoverRelease(ctx, name, true);
  assert.deepEqual(result.conflicts, ["policy", "link"]);
  assert.equal(await readlink(plan[1].path), "external");
  assert.equal(await readFile(plan.at(-1).path, "utf8"), "candidate");
});

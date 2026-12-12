import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir, readlink, rename, rmdir, symlink, unlink } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual as same } from "node:util";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const encode = value => JSON.stringify(value, null, 2);

export function transactionId(name) {
  if (typeof name !== "string" || !name.endsWith(".json") || !uuid.test(name.slice(0, -5))) {
    throw new Error("expected a supervised release UUID v4 receipt basename");
  }
  return name.slice(0, -5);
}

async function absent(path) {
  try { await lstat(path); return false; }
  catch (error) { if (error.code === "ENOENT") return true; throw error; }
}

async function safe(ctx, path) {
  const rel = relative(ctx.userHome, path);
  if (!rel || rel.startsWith("..") || rel.includes(":") || resolve(ctx.userHome, rel) !== path ||
      await ctx.symlinkAncestor(path)) throw new Error("unsafe release path or redirected ancestor");
}

// Ordinary lifecycle writers also acquire this directory with mkdir. Reclaim
// only a dead process's unique token for the exact receipt being recovered.
export async function withReleaseLock(ctx, name, recovering, run) {
  const id = transactionId(name);
  const lock = join(ctx.stateDir, "lifecycle.lock");
  await safe(ctx, lock);
  try { await mkdir(lock); }
  catch (error) {
    if (error.code !== "EEXIST" || !recovering || !(await lstat(lock)).isDirectory()) throw error;
    const entries = await readdir(lock);
    const [owner, pid, nonce] = entries[0]?.split(".") ?? [];
    if (entries.length !== 1 || owner !== id || !uuid.test(nonce) || !/^[1-9]\d*$/.test(pid) ||
        entries[0] !== [owner, pid, nonce].join(".")) throw new Error("unknown lifecycle lock owner");
    try { process.kill(Number(pid), 0); throw new Error("active lifecycle lock owner"); }
    catch (reason) { if (reason.code !== "ESRCH") throw reason; }
    await rmdir(join(lock, entries[0]));
    await rmdir(lock);
    await mkdir(lock);
  }
  const token = join(lock, [id, process.pid, randomUUID()].join("."));
  try {
    await mkdir(token);
    try { return await run(); }
    finally { await rmdir(token); }
  } finally { await rmdir(lock); }
}

async function syncDir(path) {
  if (process.platform === "win32") return; // Windows does not support directory fsync via Node.
  const handle = await open(path, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

function file(bytes, mode) {
  return { kind: "file", mode, bytes: Buffer.from(bytes).toString("base64") };
}

async function snapshot(ctx, path) {
  await safe(ctx, path);
  const info = await lstat(path);
  if (info.isSymbolicLink()) return { kind: "symlink", target: await readlink(path) };
  if (!info.isFile() || info.nlink !== 1 || info.mode & 0o7000 ||
      (process.getuid && info.uid !== process.getuid())) throw new Error("unexpected release file type or owner");
  return file(await readFile(path), info.mode & 0o777);
}

async function replace(ctx, path, expected, desired) {
  await safe(ctx, path);
  const dir = dirname(path);
  const temp = join(dir, "." + randomUUID() + ".agent-os.tmp");
  let staged = false;
  try {
    if (desired.kind === "symlink") {
      await symlink(desired.target, temp);
      staged = true;
    } else {
      const handle = await open(temp, "wx", 0o600);
      staged = true;
      try {
        await handle.writeFile(Buffer.from(desired.bytes, "base64"));
        await handle.chmod(desired.mode);
        await handle.sync();
      } finally { await handle.close(); }
    }
    if (!same(await snapshot(ctx, temp), desired)) throw new Error("staged release readback mismatch");
    const unchanged = expected === null ? await absent(path) : same(await snapshot(ctx, path), expected);
    if (!unchanged) throw new Error("release input changed before write");
    await rename(temp, path);
    staged = false;
    await syncDir(dir);
    if (!same(await snapshot(ctx, path), desired)) throw new Error("release readback mismatch");
  } finally { if (staged) await unlink(temp); }
}

const privateMode = process.platform === "win32" ? 0o666 : 0o600;
const decode = image => Buffer.from(image.bytes, "base64").toString("utf8");

async function metadata(ctx, name) {
  const id = transactionId(name);
  const receiptPath = join(ctx.stateDir, "releases", name);
  const journalPath = join(ctx.stateDir, "backups", id, "transaction.json");
  await safe(ctx, receiptPath);
  await safe(ctx, journalPath);
  return { id, receiptPath, journalPath };
}

// All preimages and postimages, including the final ledger, are durable
// before the first destination changes. No intermediate ledger is installed.
export async function applyTransaction(ctx, plan, state, receipt, verify, checkpoint = () => {}) {
  const name = receipt.backupId + ".json";
  const { receiptPath, journalPath } = await metadata(ctx, name);
  const entries = [];
  const seen = new Set();
  for (const item of plan) {
    const prior = ctx.previousState.managed.find(record => record.path === item.path);
    if (!prior || prior.id !== item.id || prior.kind !== item.kind || seen.has(item.path) ||
        !["unchanged", "update"].includes(item.status)) throw new Error("supervised release requires existing, uniquely owned targets");
    seen.add(item.path);
    if (item.status === "unchanged") continue;
    const before = await snapshot(ctx, item.path);
    const link = item.kind === "symlink";
    if (link ? before.kind !== "symlink" || before.target !== item.currentTarget :
      before.kind !== "file" || before.mode !== item.mode || before.bytes !== Buffer.from(item.current).toString("base64")) throw new Error("stale release input");
    const after = link ? { kind: "symlink", target: item.linkTarget } : file(item.next, before.mode);
    entries.push({ id: item.id, path: item.path, before, after });
  }
  if (seen.size !== ctx.previousState.managed.length || seen.has(ctx.statePath)) throw new Error("supervised ownership scope changed");
  const ledger = await snapshot(ctx, ctx.statePath);
  if (!same(JSON.parse(decode(ledger)), ctx.previousState)) throw new Error("stale release ledger");
  const promotedAt = new Date().toISOString();
  state.release = { revision: receipt.revision, planDigest: receipt.planDigest, promotedAt, receipt: name };
  entries.push({ id: "ledger", path: ctx.statePath, before: ledger, after: file(encode(state), ledger.mode) });
  const journal = encode({ schema: 1, name, planDigest: receipt.planDigest, entries });
  receipt.journalHash = hash(journal);
  await mkdir(dirname(receiptPath), { recursive: true, mode: 0o700 });
  await mkdir(dirname(dirname(journalPath)), { recursive: true, mode: 0o700 });
  await mkdir(dirname(journalPath), { mode: 0o700 });
  await syncDir(ctx.stateDir);
  await syncDir(dirname(dirname(journalPath)));
  await replace(ctx, journalPath, null, file(journal, privateMode));
  const started = file(encode(receipt), privateMode);
  await replace(ctx, receiptPath, null, started);
  try {
    for (const entry of entries) {
      await checkpoint("before", entry.id);
      await replace(ctx, entry.path, entry.before, entry.after);
      await checkpoint("after", entry.id);
    }
    await verify();
    await replace(ctx, receiptPath, started, file(encode({ ...receipt, promotedAt, status: "verified" }), privateMode));
  } catch (error) {
    const result = await recoverRelease(ctx, name, true);
    throw new Error("supervised release " + name + " " + result.status + ": " + error.message, { cause: error });
  }
}

export async function recoverRelease(ctx, name, apply) {
  const { id, receiptPath, journalPath } = await metadata(ctx, name);
  const original = await snapshot(ctx, receiptPath);
  const receipt = JSON.parse(decode(original));
  const journal = decode(await snapshot(ctx, journalPath));
  if (receipt.backupId !== id || receipt.schema !== 1 || receipt.journalHash !== hash(journal) ||
      !["started", "verified", "rolled-back"].includes(receipt.status)) throw new Error("invalid supervised receipt or journal hash");
  const { schema, name: recordedName, entries, planDigest } = JSON.parse(journal);
  const ledger = entries.at(-1);
  if (schema !== 1 || recordedName !== name || planDigest !== receipt.planDigest ||
      ledger.id !== "ledger" || ledger.path !== ctx.statePath ||
      new Set(entries.map(entry => entry.path)).size !== entries.length) throw new Error("invalid recovery journal");
  const beforeState = JSON.parse(decode(ledger.before));
  const afterState = JSON.parse(decode(ledger.after));
  if (afterState.release.receipt !== name || afterState.release.revision !== receipt.revision ||
      afterState.release.planDigest !== planDigest) throw new Error("invalid recovery ledger");
  const conflicts = [], restore = [];
  for (const entry of entries) {
    if (entry !== ledger) {
      const owned = record => record.path === entry.path && record.id === entry.id &&
        (record.kind === "symlink" ? "symlink" : "file") === entry.before.kind;
      if (!beforeState.managed.some(owned) || !afterState.managed.some(owned) ||
          entry.after.kind !== entry.before.kind || entry.after.mode !== entry.before.mode) throw new Error("invalid recovery ownership");
    }
    const current = await snapshot(ctx, entry.path).catch(() => null);
    if (same(current, entry.before)) continue;
    if (receipt.status !== "rolled-back" && same(current, entry.after)) restore.push(entry);
    else conflicts.push(entry.id);
  }
  const result = { receipt: name, conflicts, restore: restore.map(entry => entry.id) };
  if (conflicts.length) return { ...result, status: "conflict" };
  if (receipt.status !== "rolled-back") {
    if (!apply) return { ...result, status: "ready" };
    for (const entry of restore) await replace(ctx, entry.path, entry.after, entry.before);
    for (const entry of entries) {
      if (!same(await snapshot(ctx, entry.path), entry.before)) throw new Error("rollback readback mismatch");
    }
    await replace(ctx, receiptPath, original, file(encode({ ...receipt, previousStatus: receipt.status,
      status: "rolled-back", recoveredAt: new Date().toISOString() }), original.mode));
  }
  return { ...result, status: "rolled-back" };
}

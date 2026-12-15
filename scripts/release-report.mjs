import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir, readlink, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCheckoutStatus } from "./git-checkout-status.mjs";

const upstreamRef = "refs/heads/main";
const revisionPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const digestPattern = /^[a-f0-9]{64}$/;
const receiptPattern = /^[a-z0-9][a-z0-9.-]{0,99}\.json$/i;
const startMarker = "<!-- agent-os:start";
const endMarker = "<!-- agent-os:end -->";
const missing = error => error.code === "ENOENT" || error.code === "ENOTDIR";
const sha256 = value => createHash("sha256").update(value).digest("hex");

function parseArgs(args) {
  const paths = {
    checkout: fileURLToPath(new URL("../", import.meta.url)),
    home: homedir(),
    skipUpstream: false,
  };
  const seen = new Set();
  for (let index = 0; index < args.length;) {
    const argument=args[index++];
    if (argument === "--skip-upstream") {
      if (seen.has(argument)) throw new Error("Use --skip-upstream at most once.");
      seen.add(argument);
      paths.skipUpstream=true;
      continue;
    }
    const key = argument.slice(2);
    if (!["--checkout", "--home"].includes(argument) || seen.has(key) || !isAbsolute(args[index] ?? "")) {
      throw new Error("Use --checkout ABS, --home ABS and --skip-upstream at most once each.");
    }
    seen.add(key);
    paths[key] = resolve(args[index++]);
  }
  return paths;
}

function git(checkout, args) {
  // Keep repo selection explicit. Disabled optional locks prevent a status
  // probe from refreshing the index, and disabled fsmonitor avoids hooks.
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
  for (const name of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_NAMESPACE"]) {
    delete env[name];
  }
  const result = spawnSync("git", ["-C", checkout, "-c", "core.fsmonitor=false", "-c", "protocol.ext.allow=never", ...args], {
    env, encoding: "utf8", windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024,
  });
  return { code: result.status, output: result.stdout?.trimEnd() ?? "" };
}

function below(root, path) {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function inspectCheckout(directory) {
  try {
    const root = await realpath(directory);
    const top = git(root, ["rev-parse", "--show-toplevel"]);
    if (top.code !== 0 || await realpath(top.output) !== root) return null;
    const status = git(root, ["status", "--porcelain=v2", "--branch", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"]);
    if (status.code !== 0) return null;
    const parsed=parseCheckoutStatus(status.output);
    const branch=git(root,["symbolic-ref","-q","HEAD"]);
    if (!parsed || ![0,1].includes(branch.code) || (branch.code===1 && parsed.branch!=="(detached)")) return null;
    return { root, revision:parsed.revision, detached: branch.code===1, clean:parsed.clean };
  } catch {
    return null;
  }
}

async function inspectLauncher(home) {
  const windows = process.platform === "win32";
  const launcher = join(home, ".local", "bin", windows ? "agent-os.cmd" : "agent-os");
  let info;
  try {
    info = await lstat(launcher);
  } catch (error) {
    return { status: missing(error) ? "missing" : "unreadable" };
  }
  try {
    let entry;
    const expectedParent = windows ? "bootstrap" : "bin";
    const expectedName = windows ? "cli.mjs" : "agent-os";
    if (windows && info.isFile() && !info.isSymbolicLink() && info.size < 8192) {
      const script = await readFile(launcher, "utf8");
      const match = /^@echo off\r?\nnode "([^"\r\n]+)" %\*\r?\nexit \/b %errorlevel%\r?\n$/.exec(script);
      if (!match || !isAbsolute(match[1])) return { status: "unrecognized" };
      entry = match[1];
    } else if (!windows && info.isSymbolicLink()) {
      entry = resolve(await realpath(dirname(launcher)), await readlink(launcher));
    } else {
      return { status: "unrecognized" };
    }
    const physicalEntry = await realpath(entry);
    const parent = dirname(physicalEntry);
    const entryInfo = await lstat(physicalEntry);
    if (basename(parent) !== expectedParent || basename(physicalEntry) !== expectedName ||
        !entryInfo.isFile() || (!windows && (entryInfo.mode & 0o111) === 0)) {
      return { status: "unrecognized" };
    }
    const checkout = await inspectCheckout(dirname(parent));
    return checkout ? { status: "recognized", checkout } : { status: "checkout-unverifiable" };
  } catch (error) {
    return { status: missing(error) ? "target-missing" : "unreadable" };
  }
}

function managedBlock(text) {
  const first = text.indexOf(startMarker);
  const last = text.indexOf(endMarker);
  if (first < 0 || last < first || text.indexOf(startMarker, first + startMarker.length) !== -1
      || text.indexOf(endMarker, last + endMarker.length) !== -1) return null;
  return text.slice(first, last + endMarker.length);
}

async function unredirectedParent(path) {
  // Reject both outgoing redirects and aliases within the selected home.
  return relative(dirname(path), await realpath(dirname(path))) === "";
}

async function regularFile(path) {
  if (!await unredirectedParent(path)) return null;
  const info = await lstat(path);
  return info.isFile() && !info.isSymbolicLink() ? info : null;
}

async function inspectReceipts(home, provenance) {
  const root = join(home, ".agent-os", "releases");
  const receiptName = provenance?.receipt;
  try {
    if (!await unredirectedParent(join(root, "probe"))) return { status: "unsafe" };
    const names = (await readdir(root)).filter(name => receiptPattern.test(name)).sort();

    const read = async name => {
      const path = join(root, name);
      return await regularFile(path) ? JSON.parse(await readFile(path, "utf8")) : null;
    };
    // Supervised releases use UUIDs so their names survive a controller crash.
    // Keep rolled-back receipts for evidence without displacing the restored ledger.
    let latest, timestamp = -Infinity;
    for (const name of names) {
      const record = await read(name);
      if (record?.status === "rolled-back" && record?.journalHash) continue;
      const time = Date.parse(record?.startedAt ?? record?.promotedAt);
      if (!Number.isFinite(time) && name !== receiptName) return { status: "recovery-required", latest: name };
      if (!latest || time >= timestamp) {
        latest = name;
        timestamp = time;
      }
    }
    if (latest && latest !== receiptName) {
      const last = await read(latest);
      if (last?.status !== "verified") return { status: "recovery-required", latest };
      return { status: "ledger-receipt-mismatch", latest };
    }
    if (!receiptName) return { status: "missing" };
    const receipt = await read(receiptName);
    if (receipt?.schema !== 1 || receipt.status !== "verified" || receipt.revision !== provenance.revision ||
        receipt.planDigest !== provenance.planDigest || receipt.promotedAt !== provenance.promotedAt) {
      return { status: "ledger-receipt-mismatch" };
    }
    return { status: "verified", file: receiptName };
  } catch (error) {
    return { status: missing(error) ? "missing" : error instanceof SyntaxError ? "invalid" : "unreadable" };
  }
}

async function checkRecord(record, launcher) {
  try {
    if (!await unredirectedParent(record.path)) return "redirected-parent";
    const info = await lstat(record.path);
    if (record.kind === "symlink") {
      if (!info.isSymbolicLink()) return "wrong-type";
      if (await readlink(record.path) !== record.linkTarget) return "link-changed";
      const target = await realpath(record.path);
      if (/^[^:]+:(?:command|skill)-link:/.test(record.id) && launcher.status === "recognized"
          && !below(launcher.checkout.root, target)) return "outside-active-release";
      return null;
    }
    if (!info.isFile() || info.isSymbolicLink()) return "wrong-type";
    const content = await readFile(record.path, "utf8");
    if (record.kind === "file") return sha256(content) === record.hash ? null : "content-changed";
    const block = managedBlock(content);
    if (block === null) return "missing-or-ambiguous-block";
    return sha256(block) === record.blockHash ? null : "block-changed";
  } catch (error) {
    return missing(error) ? "missing" : "unreadable";
  }
}

function validRecord(home, record) {
  if (!record || typeof record.id !== "string" || typeof record.path !== "string" ||
      resolve(record.path) !== record.path || !below(home, record.path)) return false;
  if (record.kind === "symlink") return typeof record.linkTarget === "string" && record.linkTarget !== "";
  if (record.kind === "file") return typeof record.hash === "string" && digestPattern.test(record.hash);
  return record.kind === "managed-block" && typeof record.blockHash === "string" && digestPattern.test(record.blockHash);
}

async function inspectLedger(home, launcher) {
  const path = join(home, ".agent-os", "state.json");
  try {
    if (!await regularFile(path)) return { status: "unsafe" };
    const original = await readFile(path);
    const ledger = JSON.parse(original);
    if (ledger?.schema !== 1 || !Array.isArray(ledger.managed)) return { status: "invalid" };
    const records = ledger.managed;
    if (records.some(record => !validRecord(home, record)) ||
        new Set(records.map(record => process.platform === "win32" ? record.path.toLowerCase() : record.path)).size !== records.length) {
      return { status: "invalid" };
    }
    const drift = [];
    for (const record of records) {
      const reason = await checkRecord(record, launcher);
      if (!reason) continue;
      const id = /^[a-z0-9_:./\\-]{1,180}$/i.test(record.id) ? record.id : "<unrecognized>";
      drift.push({ id, reason });
    }
    if (!(await readFile(path)).equals(original)) return { status: "changed-during-check" };
    const release = ledger.release;
    const provenance = release && typeof release.revision === "string" && revisionPattern.test(release.revision) &&
      typeof release.planDigest === "string" && digestPattern.test(release.planDigest) &&
      typeof release.promotedAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(release.promotedAt) &&
      Number.isFinite(Date.parse(release.promotedAt))
      ? {
        revision: release.revision,
        planDigest: release.planDigest,
        promotedAt: release.promotedAt,
        receipt: typeof release.receipt === "string" && receiptPattern.test(release.receipt) ? release.receipt : null,
      } : null;
    const launcherPath = join(home, ".local", "bin", process.platform === "win32" ? "agent-os.cmd" : "agent-os");
    const ownsLauncher = records.some(record => record.id === "agent-os:launcher" && relative(launcherPath, record.path) === "");
    const receipt = await inspectReceipts(home, provenance);
    return { status: "read", provenance, receipt, ownsLauncher, checked: records.length, driftCount: drift.length, drift: drift.slice(0, 20) };
  } catch (error) {
    return { status: missing(error) ? "missing" : error instanceof SyntaxError ? "invalid" : "unreadable" };
  }
}

async function lifecycleBusy(home) {
  try {
    await lstat(join(home, ".agent-os", "lifecycle.lock"));
    return true;
  } catch (error) {
    return !missing(error);
  }
}

async function releaseReport(paths) {
  const issues = [];
  const add = (code, action) => issues.push({ code, action });
  const home = await realpath(paths.home);
  const lockedBefore = await lifecycleBusy(home);
  const candidate = await inspectCheckout(paths.checkout);
  let upstream = null;
  if (candidate && !paths.skipUpstream) {
    const lookup = git(candidate.root, ["ls-remote", "--exit-code", "origin", upstreamRef]);
    const [revision, ref] = lookup.output.split("\t");
    if (lookup.code === 0 && revisionPattern.test(revision) && ref === upstreamRef) upstream = revision;
  }
  if (!upstream && !paths.skipUpstream) add("upstream-unverified", "Check Git, network access and the selected checkout's origin main ref.");
  if (!candidate) add("candidate-unverifiable", "Point --checkout at the root of the intended Agent OS Git checkout.");
  else {
    if (!candidate.clean) add("candidate-dirty", "Preserve local changes before preparing a clean release candidate.");
    if (upstream && candidate.revision !== upstream) add("candidate-not-main", "Fetch and prepare the exact reported upstream revision separately.");
  }
  const launcher = await inspectLauncher(home);
  const ledger = await inspectLedger(home, launcher);
  if (launcher.status !== "recognized") add(`launcher-${launcher.status}`, "Inspect the local launcher and preview its deployment from a verified release.");
  else {
    if (!launcher.checkout.clean) add("active-checkout-dirty", "Preserve the active source changes and stage a clean pinned release separately.");
    if (!launcher.checkout.detached) add("active-checkout-unpinned", "Use a detached release checkout so a branch update cannot change the live CLI.");
    if (ledger.provenance && launcher.checkout.revision !== ledger.provenance.revision) {
      add("launcher-revision-mismatch", "Reconcile the live launcher and deployment receipt through a reviewed release operation.");
    }
  }
  if (ledger.status !== "read") add(`ledger-${ledger.status}`, "Inspect the installer ledger and use supported recovery before any promotion.");
  else {
    if (!ledger.provenance) add("release-unrecorded", "Preview the first recorded promotion from a verified revision.");
    if ((ledger.provenance || ledger.receipt.status !== "missing") && ledger.receipt.status !== "verified") {
      add(`receipt-${ledger.receipt.status}`, "Inspect the latest release receipt and its backups before another promotion.");
    }
    if (!ledger.ownsLauncher) add("launcher-unowned", "Reconcile launcher ownership in the reviewed installation.");
    if (ledger.driftCount) add("managed-drift", "Preserve divergent content and reconcile every reported target before promotion.");
    if (ledger.provenance && upstream && ledger.provenance.revision !== upstream) {
      add("deployed-release-not-main", "Review and promote the verified upstream revision separately from the active checkout.");
    }
  }
  if (lockedBefore || await lifecycleBusy(home)) add("lifecycle-busy", "Wait for the lifecycle operation or inspect its lock, then rerun the report.");
  return {
    schemaVersion: 1,
    ok: issues.length === 0,
    upstream: { ref: upstreamRef, revision: upstream },
    candidate: candidate && { revision: candidate.revision, clean: candidate.clean, detached: candidate.detached },
    launcher: {
      status: launcher.status,
      ...(launcher.checkout && { revision: launcher.checkout.revision, clean: launcher.checkout.clean, detached: launcher.checkout.detached }),
    },
    ledger,
    issues,
  };
}

if (process.argv.slice(2).join(" ") === "--help") {
  console.log("Usage: node scripts/release-report.mjs [--checkout ABS] [--home ABS] [--skip-upstream]");
} else {
  try {
    const paths = parseArgs(process.argv.slice(2));
    const report = await releaseReport(paths);
    console.log(JSON.stringify(report));
    process.exitCode = report.ok ? 0 : 1;
  } catch (error) {
    const reason = error.code ? "Check that the selected home is readable." : error.message;
    console.error(reason);
    process.exitCode = 2;
  }
}

import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, rename, rm, lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { semanticContract, semanticContractHash, semanticTextHash } from "./lifecycle.mjs";

const CATALOG = "manifest/workflow-templates.json";
const classes = new Set(["general", "adapter", "project", "uncertain"]);
const sha = data => createHash("sha256").update(data).digest("hex");
const digest = value => sha(JSON.stringify(value));
const assert = (value, message) => { if (!value) throw new Error(message); };
const idPattern = /^[a-z0-9][a-z0-9-]{0,79}$/;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parse(args) {
  const options = { action: args[0] ?? "check" };
  const flags = new Set(["apply"]);
  for (let i = 1; i < args.length; i++) {
    assert(args[i].startsWith("--"), "Use named options");
    const name = args[i].slice(2);
    assert(!Object.hasOwn(options, name), "Duplicate option --" + name);
    if (flags.has(name)) options[name] = true;
    else { assert(args[i + 1] && !args[i + 1].startsWith("--"), "Missing --" + name); options[name] = args[++i]; }
  }
  const common = ["project", "template", "id", "assessment", "classification", "reason", "input", "incident", "by", "regression", "compatibility", "decision", "note", "apply", "plan-digest", "other"];
  assert(Object.keys(options).every(k => k === "action" || common.includes(k)), "Unknown improvement option");
  assert(!options.incident || options.action === "assess", "Incident intake belongs to assess");
  return options;
}

function portablePath(path) {
  assert(typeof path === "string" && path.length > 0 && !isAbsolute(path) &&
    !/[\\:*?"<>|\x00-\x1f]/.test(path) && path.split("/").every(p => p && p !== "." && p !== ".." && !/[ .]$/.test(p) &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)) &&
    !path.split("/").some(p => p.toLowerCase() === ".git"), "Use a safe relative package path");
  return path;
}

async function safeFile(root, path, { missing = false } = {}) {
  portablePath(path);
  const base = await realpath(root);
  let current = base;
  const parts = path.split("/");
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]);
    try {
      const stat = await lstat(current);
      assert(!stat.isSymbolicLink(), "Symlink paths are not eligible");
      assert(i === parts.length - 1 ? stat.isFile() : stat.isDirectory(), "Invalid file ancestry");
    } catch (error) {
      if (missing && error.code === "ENOENT") return null;
      throw error;
    }
  }
  return current;
}

async function safeDirectory(root, path) {
  portablePath(path);
  let current = await realpath(root);
  for (const part of path.split("/")) {
    current = join(current, part);
    const stat = await lstat(current);
    assert(stat.isDirectory() && !stat.isSymbolicLink(), "Package directory must use regular ancestry");
  }
  return current;
}

async function withCatalogLock(root, run) {
  const parent = await safeDirectory(root, "manifest");
  return lock(parent, run, ".workflow-template-promotion-lock");
}

async function privateHome(project) {
  const actual = await realpath(project);
  const top = execFileSync("git", ["-C", actual, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  assert(await realpath(top) === actual, "Use the project checkout root");
  const common = execFileSync("git", ["-C", actual, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
  const base = join(await realpath(common), "agent-os-template-improvements");
  await mkdir(base, { recursive: true, mode: 0o700 });
  const st = await lstat(base);
  assert(st.isDirectory() && !st.isSymbolicLink(), "Invalid private improvement store");
  return { project: actual, base };
}

async function lock(base, run, name = "lock") {
  const path = join(base, name);
  await mkdir(path);
  try { return await run(); } finally { await rm(path, { recursive: true }); }
}

async function json(path) { return JSON.parse(await readFile(path, "utf8")); }
async function writeNew(path, value) {
  await writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}
async function replace(path, value) {
  const temp = path + "." + randomUUID() + ".tmp";
  try { await writeNew(temp, value); await rename(temp, path); } finally { await rm(temp, { force: true }); }
}
async function catalog(root, id, version) {
  const path = await safeFile(root, CATALOG);
  const raw = await readFile(path);
  const data = JSON.parse(raw);
  assert(data.version === 1 && Array.isArray(data.templates), "Invalid workflow catalog");
  const template = data.templates.find(t => t.id === id);
  assert(template, "Unknown template " + id);
  const release = template.versions.find(v => v.version === (version ?? template.latest));
  assert(release && Array.isArray(release.files), "Unknown template release");
  const packageRoot = await safeDirectory(root, release.root);
  const files = {};
  for (const file of release.files) {
    portablePath(file.target); portablePath(file.source);
    const text = await readFile(await safeFile(packageRoot, file.source), "utf8");
    files[file.source] = text;
  }
  return { path, raw, data, template, release, files, packageRoot };
}

async function adopted(project, id) {
  const file = await safeFile(project, ".agent-os/templates.json");
  const state = await json(file);
  const record = state.adoptions?.[id];
  assert(state.version === 1 && record, "Project has not adopted this template");
  assert(record.files && typeof record.files === "object", "Invalid adoption file inventory");
  return { record, bindingHash: sha(await readFile(file)) };
}

async function changes(project, id) {
  const { record, bindingHash } = await adopted(project, id);
  const files = [];
  for (const [target, meta] of Object.entries(record.files)) {
    const file = await safeFile(project, target, { missing: true });
    const hash = file ? sha(await readFile(file)) : null;
    if (hash !== meta.hash) files.push({ target, source: meta.source, component: meta.component, kind: "owned", baseline: meta.hash, current: hash });
  }
  assert(record.watches === undefined || Array.isArray(record.watches), "Invalid monitored workflow references");
  for (const watch of record.watches ?? []) {
    portablePath(watch.path); portablePath(watch.source);
    assert(/^[0-9a-f]{64}$/.test(watch.hash ?? ""), "Invalid monitored baseline hash");
    const file = await safeFile(project, watch.path, { missing: true });
    const hash = file ? sha(await readFile(file)) : null;
    if (hash !== watch.hash) files.push({ target: watch.path, source: watch.source, component: "watch",
      kind: "watched", baseline: watch.hash, current: hash });
  }
  return { template: id, templateVersion: record.templateVersion, bindingHash, files };
}

function publicAssessment(record) {
  return { id: record.id, template: record.snapshot.template, version: record.snapshot.templateVersion,
    classification: record.classification, reason: record.reason, changed: record.snapshot.files,
    snapshotHash: digest(record.snapshot), status: record.status, next: record.next,
    ...(record.snapshot.incident ? { incident: record.snapshot.incident, owner: record.snapshot.incident.owner } : {}) };
}

// Intake is an explicit sanitized lesson, never a conversation or project-file copy.
async function snapshotFor(project, id, incidentPath) {
  const snapshot = await changes(project, id);
  if (!incidentPath) return snapshot;
  const actual = await realpath(incidentPath), info = await lstat(actual);
  assert(info.isFile() && info.size > 0 && info.size <= 32768, "Incident must be bounded JSON");
  const raw = await readFile(actual), incident = JSON.parse(raw);
  const keys = ["schemaVersion", "id", "reason", "applicability", "sourceRefs", "owner", "next"];
  assert(incident.schemaVersion === 1 && Object.keys(incident).every(k => keys.includes(k)) && idPattern.test(incident.id ?? ""),
    "Invalid sanitized incident identity or fields");
  for (const key of ["reason", "applicability", "owner", "next"]) {
    assert(typeof incident[key] === "string" && incident[key].trim() && incident[key].length <= 4096, "Incident needs bounded " + key);
    sanitized(incident[key]);
  }
  assert(Array.isArray(incident.sourceRefs) && incident.sourceRefs.length > 0 && incident.sourceRefs.length <= 32,
    "Incident needs explicit bounded source references");
  const seen = new Set();
  for (const ref of incident.sourceRefs) {
    assert(ref && Object.keys(ref).every(k => ["path", "hash"].includes(k)) && /^[0-9a-f]{64}$/.test(ref.hash ?? ""), "Invalid incident source identity");
    portablePath(ref.path); sanitized(ref.path);
    assert(!seen.has(ref.path.toLowerCase()), "Duplicate incident source reference"); seen.add(ref.path.toLowerCase());
    assert(sha(await readFile(await safeFile(project, ref.path))) === ref.hash, "Incident source changed");
  }
  return { ...snapshot, incident: { ...incident, inputHash: sha(raw) } };
}

async function loadAssessment(base, id) {
  assert(idPattern.test(id ?? ""), "Invalid assessment id");
  return json(join(base, id + ".assessment.json"));
}

async function loadCandidate(base, id) {
  assert(idPattern.test(id ?? ""), "Invalid candidate id");
  return json(join(base, id + ".candidate.json"));
}

function sanitized(text) {
  assert(typeof text === "string" && Buffer.byteLength(text) <= 1024 * 1024, "Replacement is not bounded text");
  assert(!text.includes("\0"), "Binary data is not portable workflow content");
  assert(!/[A-Za-z]:[\\/]|\/Users\/|\/home\/|\\\\[^\\\s]+\\/.test(text), "Private absolute path in replacement");
  assert(!/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|(?:sk-|gh[pousr]_)[A-Za-z0-9_-]{16,}|(?:password|api[_-]?key|access[_-]?token)\s*[:=]\s*["'][^"'<>]{8,}["']/i.test(text),
    "Potential credential in replacement");
}

async function evidence(path, candidate, kind) {
  assert(path, "Regression and compatibility evidence are required");
  const actual = await realpath(path);
  const stat = await lstat(actual);
  assert(stat.isFile() && stat.size > 0 && stat.size <= 16 * 1024 * 1024, "Invalid review evidence file");
  const raw = await readFile(actual);
  if (candidate) {
    const data = JSON.parse(raw);
    assert(data.schemaVersion === 1 && data.kind === kind && data.candidate === candidate.id &&
      data.payloadHash === candidate.payloadHash && data.exitCode === 0 &&
      Array.isArray(data.command) && data.command.length > 0 && data.command.every(x => typeof x === "string") &&
      typeof data.scope === "string" && data.scope.trim() && Array.isArray(data.checks) && data.checks.length > 0,
      "Evidence must bind successful actual checks to this candidate and scope");
  }
  return { path: actual, hash: sha(raw) };
}

async function checkEvidence(proof) {
  assert(proof && (await evidence(proof.path)).hash === proof.hash, "Review evidence changed");
}

async function candidateFresh(root, project, candidate) {
  assert(candidate.schemaVersion === 1 && candidate.project === project, "Candidate belongs to another project");
  const actual = await snapshotFor(project, candidate.template, candidate.incidentPath);
  assert(digest(actual) === candidate.assessmentHash, "Project workflow changed after assessment");
  const current = await catalog(root, candidate.template, candidate.baseVersion);
  assert(sha(current.raw) === candidate.catalogHash, "Catalog changed after proposal");
  assert(digest(current.files) === candidate.packageHash, "Template source changed after proposal");
  assert(digest(candidate.payload) === candidate.payloadHash, "Candidate payload changed");
  return current;
}

async function finishPromotion(base, candidate) {
  candidate.status = "promoted";
  candidate.promotedVersion = candidate.payload.version;
  const assessment = await loadAssessment(base, candidate.assessment);
  assessment.status = "promoted";
  assessment.next = "Verify, publish and deploy the template through the Agent OS release process";
  await replace(join(base, assessment.id + ".assessment.json"), assessment);
  await replace(join(base, candidate.id + ".candidate.json"), candidate);
  return { id: candidate.id, status: candidate.status, version: candidate.promotedVersion,
    root: candidate.transaction.root, planDigest: candidate.planDigest,
    next: "Complete Agent OS verification, publish verified main and sync eligible adopters" };
}

async function resumePromotion(root, project, base, candidate, opt) {
  assert(opt.apply && opt["plan-digest"] === candidate.planDigest, "Resume requires the original reviewed plan digest");
  assert(candidate.project === project && candidate.payloadHash === digest(candidate.payload) &&
    digest(await snapshotFor(project, candidate.template, candidate.incidentPath)) === candidate.assessmentHash, "Interrupted candidate inputs changed");
  await checkEvidence(candidate.review.regression); await checkEvidence(candidate.review.compatibility);
  const predecessor = await catalog(root, candidate.template, candidate.baseVersion);
  assert(digest(predecessor.files) === candidate.packageHash, "Predecessor template changed");
  const tx = candidate.transaction;
  assert(tx && digest(tx.plan) === candidate.planDigest && tx.plan.payloadHash === candidate.payloadHash, "Invalid promotion journal");
  const target = await safeDirectory(root, tx.root);
  for (const file of tx.plan.files) assert(sha(await readFile(await safeFile(target, file.source))) === file.hash,
    "Interrupted package is incomplete or changed; preserve it for recovery");
  const path = await safeFile(root, CATALOG), raw = await readFile(path);
  assert(sha(raw) === tx.sourceHash || sha(raw) === tx.targetHash, "Catalog changed during interrupted promotion");
  assert(digest(tx.catalog) === tx.catalogDigest, "Promotion journal changed");
  if (sha(raw) === tx.sourceHash) await replace(path, tx.catalog);
  return finishPromotion(base, candidate);
}

function forwardVersion(base, next) {
  assert(versionPattern.test(next), "Use a stable three-part template version");
  const a = base.split(".").map(Number), b = next.split(".").map(Number);
  assert(b.some((n, i) => n !== a[i] && b.slice(0, i).every((v, j) => v === a[j]) && n > a[i]), "New version must increase");
}

function proposalSemantics(current, payload) {
  const definition = { ...current.release, ...(payload.semanticContract ? { semanticContract: payload.semanticContract } : {}),
    files: [...current.release.files, ...payload.files.filter(file => !current.release.files.some(old => old.source === file.source))] };
  const before = semanticContract(current.release), after = semanticContract(definition);
  if (before || after) {
    assert(["compatible", "major"].includes(payload.semanticImpact), "Declare semanticImpact compatible or major for a semantic contract");
    const major = payload.version.split(".")[0] !== current.release.version.split(".")[0];
    const changed = semanticContractHash(current.release) !== semanticContractHash(definition);
    assert(!changed || major && payload.semanticImpact === "major", "Changed semantic contract requires a new major version");
    assert(payload.semanticImpact !== "major" || major, "Major semantic impact requires a new major version");
    assert(payload.semanticImpact !== "compatible" || !changed && !major, "Compatible semantics must retain contract and major version");
  } else assert(!payload.semanticImpact && !payload.semanticContract, "Semantic impact needs a declared contract");
  return definition;
}

/** Assess local changes and promote only explicitly supplied, reviewed portable content. */
export async function improvements(root, args) {
  const opt = parse(args);
  assert(opt.project, "--project is required");
  const id = opt.template ?? "autonomous-delivery";
  assert(idPattern.test(id), "Invalid template id");
  const { project, base } = await privateHome(opt.project);
  return lock(base, async () => {
    if (opt.action === "changes" || opt.action === "check") {
      const snapshot = await changes(project, id);
      const assessments = [];
      const proposals = [];
      for (const name of await readdir(base)) {
        if (name.endsWith(".assessment.json")) {
          const a = await json(join(base, name));
          if (a.project === project && a.snapshot.template === id) assessments.push(publicAssessment(a));
        } else if (name.endsWith(".candidate.json")) {
          const c = await json(join(base, name));
          if (c.project === project && c.template === id) proposals.push({ id: c.id, status: c.status, version: c.payload.version, assessment: c.assessment });
        }
      }
      const matched = assessments.some(a => a.snapshotHash === digest(snapshot));
      return { action: opt.action, template: id, changed: snapshot.files,
        assessmentRequired: snapshot.files.length > 0 && !matched, assessments, proposals };
    }
    if (opt.action === "assess") {
      assert(classes.has(opt.classification), "Classify as general, adapter, project or uncertain");
      assert(opt.by?.trim(), "Assessment needs --by");
      const incidentPath = opt.incident ? await realpath(opt.incident) : undefined;
      const snapshot = await snapshotFor(project, id, incidentPath);
      assert(snapshot.files.length || snapshot.incident, "No adopted workflow changes to assess");
      const reason = opt.reason ?? snapshot.incident?.reason;
      assert(reason?.trim(), "Assessment needs --reason or incident reason"); sanitized(reason); sanitized(opt.by);
      assert(!snapshot.incident || snapshot.incident.owner === opt.by, "Incident owner must match assessment author");
      if (snapshot.incident) for (const name of await readdir(base)) {
        if (!name.endsWith('.assessment.json')) continue;
        const previous = await json(join(base, name));
        if (previous.project === project && previous.snapshot.template === id && previous.snapshot.incident?.id === snapshot.incident.id) {
          assert(digest(previous.snapshot) === digest(snapshot) && previous.classification === opt.classification && previous.reason === reason && previous.author === opt.by,
            "Incident identity already assessed with different inputs; use a new incident identity");
          return publicAssessment(previous);
        }
      }
      const record = { schemaVersion: 1, id: randomUUID(), project, author: opt.by,
        classification: opt.classification, reason, snapshot, ...(incidentPath ? { incidentPath } : {}), status: opt.classification === "project" ? "project-only" : "pending",
        next: snapshot.incident?.next ?? (opt.classification === "uncertain" ? "Name evidence needed to decide general applicability" :
          opt.classification === "project" ? "Keep the project customization" : "Prepare an explicitly sanitized proposal"),
        created: new Date().toISOString() };
      await writeNew(join(base, record.id + ".assessment.json"), record);
      return publicAssessment(record);
    }
    if (opt.action === "propose") {
      const assessment = await loadAssessment(base, opt.assessment);
      assert(assessment.project === project && ["general", "adapter"].includes(assessment.classification), "Assessment is not a reusable improvement");
      assert(assessment.snapshot.template === id, "Assessment template mismatch");
      assert(digest(await snapshotFor(project, id, assessment.incidentPath)) === digest(assessment.snapshot), "Project changed after assessment");
      const payload = await json(opt.input);
      assert(payload.schemaVersion === 1 && payload.version && payload.author === assessment.author && payload.classification === assessment.classification,
        "Proposal author/classification must match assessment");
      assert(payload.sanitized === true && payload.releaseNotes?.trim() && payload.migration?.trim() && payload.reason?.trim(),
        "Proposal needs sanitized declaration, reason, release notes and migration");
      sanitized(payload.releaseNotes); sanitized(payload.migration); sanitized(payload.reason); sanitized(payload.author);
      assert(Array.isArray(payload.files) && payload.files.length > 0 && payload.files.length <= 100, "Select bounded portable replacements");
      const current = await catalog(root, id, assessment.snapshot.templateVersion);
      assert(current.template.latest === current.release.version,
        "Update the adopter or reconcile its change against the latest template before proposing");
      forwardVersion(current.release.version, payload.version);
      assert(!current.template.versions.some(v => v.version === payload.version), "Version already exists");
      const seen = new Set();
      const targets = new Set(current.release.files.map(f => f.target.toLowerCase()));
      for (const file of payload.files) {
        portablePath(file.source);
        assert(!seen.has(file.source.toLowerCase()), "Duplicate replacement"); seen.add(file.source.toLowerCase());
        sanitized(file.content);
        const existing = current.release.files.find(f => f.source === file.source);
        if (!existing) {
          portablePath(file.target);
          assert(file.component && current.release.components.some(c => (typeof c === "string" ? c : c.id) === file.component), "New file needs known component");
          const target = file.target.toLowerCase();
          assert(![".agent-os/templates.json", ".agent-os/templates-state"].some(state =>
            target === state || state.startsWith(target + "/") || target.startsWith(state + "/")), "Template targets its own state");
          assert(![...targets].some(other => other === target || other.startsWith(target + "/") || target.startsWith(other + "/")),
            "Duplicate or overlapping project target");
          targets.add(target);
        } else assert(!file.target || file.target === existing.target, "Do not silently move an existing target");
      }
      proposalSemantics(current, payload);
      const candidate = { schemaVersion: 1, id: randomUUID(), project, template: id, assessment: assessment.id,
        author: payload.author, baseVersion: current.release.version, catalogHash: sha(current.raw),
        packageHash: digest(current.files), assessmentHash: digest(assessment.snapshot), ...(assessment.incidentPath ? { incidentPath: assessment.incidentPath } : {}), payload, payloadHash: digest(payload),
        status: "proposed", created: new Date().toISOString() };
      await writeNew(join(base, candidate.id + ".candidate.json"), candidate);
      assessment.candidate = candidate.id;
      await replace(join(base, assessment.id + ".assessment.json"), assessment);
      return { id: candidate.id, status: candidate.status, version: payload.version, payloadHash: candidate.payloadHash, files: payload.files.map(f => f.source),
        next: "Independent review with regression and compatibility evidence" };
    }
    if (opt.action === "review") {
      const candidate = await loadCandidate(base, opt.id);
      assert(candidate.template === id, "Candidate template mismatch");
      assert(candidate.status === "proposed" || candidate.status === "returned", "Candidate is not pending review");
      await candidateFresh(root, project, candidate);
      assert(opt.by?.trim() && opt.by !== candidate.author && opt.note?.trim(), "Independent reviewer and reason required");
      sanitized(opt.by); sanitized(opt.note);
      assert(["approve", "return", "reject"].includes(opt.decision), "Choose approve, return or reject");
      candidate.review = { by: opt.by, note: opt.note, decision: opt.decision, payloadHash: candidate.payloadHash,
        regression: opt.decision === "approve" ? await evidence(opt.regression, candidate, "regression") : null,
        compatibility: opt.decision === "approve" ? await evidence(opt.compatibility, candidate, "compatibility") : null };
      candidate.status = { approve: "reviewed", return: "returned", reject: "rejected" }[opt.decision];
      await replace(join(base, candidate.id + ".candidate.json"), candidate);
      return { id: candidate.id, status: candidate.status, next: candidate.status === "reviewed" ? "Preview promotion" : "Preserve findings and prepare a corrected proposal" };
    }
    if (opt.action === "supersede") {
      const candidate = await loadCandidate(base, opt.id);
      const other = await loadCandidate(base, opt.other);
      assert(candidate.project === project && candidate.template === id && other.project === project &&
        other.template === id && candidate.id !== other.id && !["promoted", "rejected", "superseded"].includes(candidate.status) &&
        !["rejected", "superseded"].includes(other.status), "Invalid replacement candidate");
      assert(opt.by === candidate.author && opt.note?.trim(), "Author and reason required");
      candidate.status = "superseded"; candidate.replacement = other.id; candidate.note = opt.note;
      await replace(join(base, candidate.id + ".candidate.json"), candidate);
      return { id: candidate.id, status: candidate.status, replacement: other.id };
    }
    if (opt.action === "promote") {
      return withCatalogLock(root, async () => {
      const candidate = await loadCandidate(base, opt.id);
      assert(candidate.template === id, "Candidate template mismatch");
      if (candidate.status === "promoting") return resumePromotion(root, project, base, candidate, opt);
      assert(candidate.status === "reviewed" && candidate.review?.decision === "approve", "Independent approved review required");
      const current = await candidateFresh(root, project, candidate);
      proposalSemantics(current, candidate.payload);
      assert(candidate.review.payloadHash === candidate.payloadHash && candidate.review.by !== candidate.author, "Stale or dependent review");
      await checkEvidence(candidate.review.regression); await checkEvidence(candidate.review.compatibility);
      const newRoot = basename(current.release.root) === current.release.version ?
        dirname(current.release.root).replaceAll("\\", "/") + "/" + candidate.payload.version :
        current.release.root + "-" + candidate.payload.version;
      portablePath(newRoot);
      assert(!await safeFile(root, newRoot + "/.sentinel", { missing: true }), "Unexpected package target");
      const metadata = structuredClone(current.release);
      metadata.version = candidate.payload.version; metadata.root = newRoot;
      metadata.releaseNotes = candidate.payload.releaseNotes;
      metadata.migration = candidate.payload.migration;
      if (candidate.payload.semanticContract) metadata.semanticContract = candidate.payload.semanticContract;
      delete metadata.semanticReview;
      for (const item of candidate.payload.files) {
        if (!metadata.files.some(f => f.source === item.source)) metadata.files.push({ source: item.source, target: item.target, component: item.component });
      }
      const contents = { ...current.files, ...Object.fromEntries(candidate.payload.files.map(f => [f.source, f.content])) };
      if (candidate.payload.semanticImpact === "compatible") {
        const sources = semanticContract(metadata).sources;
        metadata.semanticReview = { schemaVersion: 1, decision: "compatible", fromVersion: current.release.version,
          sourceEncoding: "utf8-lf-v1", contractHash: semanticContractHash(metadata),
          beforeSources: Object.fromEntries(sources.map(path => [path, semanticTextHash(current.files[path])])),
          afterSources: Object.fromEntries(sources.map(path => [path, semanticTextHash(contents[path])])),
          by: candidate.review.by, note: candidate.review.note, payloadHash: candidate.payloadHash,
          regressionHash: candidate.review.regression.hash, compatibilityHash: candidate.review.compatibility.hash };
      }
      const plan = { template: id, candidate: candidate.id, version: metadata.version, root: newRoot,
        catalogHash: candidate.catalogHash, packageHash: candidate.packageHash, payloadHash: candidate.payloadHash,
        ...(metadata.semanticContract ? { semanticContract: metadata.semanticContract, semanticReview: metadata.semanticReview ?? null } : {}),
        files: metadata.files.map(f => ({ ...f, hash: sha(contents[f.source]) })),
        review: candidate.review };
      const planDigest = digest(plan);
      if (!opt.apply) return { ...plan, planDigest, next: "Apply this reviewed digest, then run complete Agent OS checks and release" };
      assert(opt["plan-digest"] === planDigest, "Promotion plan changed");
      const packageDir = join(root, newRoot);
      await safeDirectory(root, dirname(newRoot).replaceAll("\\", "/"));
      try { await lstat(packageDir); throw new Error("New package directory already exists"); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      current.template.versions.push(metadata); current.template.latest = metadata.version;
      candidate.planDigest = planDigest;
      candidate.status = "promoting";
      candidate.transaction = { root: newRoot, plan, sourceHash: candidate.catalogHash,
        targetHash: sha(JSON.stringify(current.data, null, 2) + "\n"),
        catalog: current.data, catalogDigest: digest(current.data) };
      await replace(join(base, candidate.id + ".candidate.json"), candidate);
      await mkdir(packageDir);
      let published = false;
      try {
        for (const [source, content] of Object.entries(contents)) {
          const target = join(packageDir, portablePath(source));
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, content, { flag: "wx" });
        }
        await replace(current.path, current.data);
        published = true;
        return finishPromotion(base, candidate);
      } catch (error) {
        if (!published) {
          await rm(packageDir, { recursive: true });
          candidate.status = "reviewed"; delete candidate.transaction;
          await replace(join(base, candidate.id + ".candidate.json"), candidate);
        }
        throw error;
      }
      });
    }
    throw new Error("Unknown improvement command " + opt.action);
  });
}

#!/usr/bin/env node

import { access, lstat, realpath, readdir, readFile, readlink, stat } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, platform } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "bootstrap", "cli.mjs");

function option(name, { required = true } = {}) {
  const index = process.argv.indexOf(name);
  if (index === -1) {
    if (required) throw new Error(`${name} is required`);
    return null;
  }
  if (!process.argv[index + 1]) throw new Error(`${name} requires a path`);
  return resolve(process.argv[index + 1]);
}

function valueOption(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return null;
  if (!process.argv[index + 1]) throw new Error(`${name} requires a value`);
  return process.argv[index + 1];
}

function normalizePlatform(value) {
  if (value === null) return null;
  const aliases = { windows: "win32", win32: "win32", macos: "darwin", darwin: "darwin", linux: "linux" };
  if (!Object.hasOwn(aliases, value)) throw new Error(`unsupported --platform: ${value}`);
  return aliases[value];
}

function strictKeys(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) throw new Error(`${label} has unknown fields: ${unknown.join(", ")}`);
}

// Validate the complete path before opening a managed file. Only the exact
// platform aliases and an explicitly verified discovery link may be traversed.
async function regularPathStatus(path, discovery = null) {
  const parents = [];
  for (let parent = dirname(resolve(path)); ; parent = dirname(parent)) {
    parents.push(parent);
    if (dirname(parent) === parent) break;
  }
  try {
    for (const parent of parents.reverse()) {
      const info = await lstat(parent);
      if (info.isSymbolicLink()) {
        const systemAlias = platform() === "darwin" && ["/var", "/tmp", "/etc"].includes(parent)
          && await realpath(parent) === `/private${parent}`;
        const declaredLink = discovery && parent === discovery.path
          && (!discovery.target || await realpath(parent) === await realpath(discovery.target));
        if (!systemAlias && !declaredLink) return "root-mismatch";
      } else if (!info.isDirectory()) return "root-mismatch";
    }
    return (await lstat(path)).isFile() ? "match" : "root-mismatch";
  } catch (error) {
    if (error.code === "ENOENT") return "missing";
    if (["ENOTDIR", "ELOOP"].includes(error.code)) return "root-mismatch";
    throw error;
  }
}

export async function sourcePath(path, label, root = ROOT) {
  if (typeof path !== "string" || !path || /^(?:[A-Za-z]:|[\\/~])/.test(path)) throw new Error(`${label} must be a repository-relative path`);
  const absolute = resolve(root, path);
  if (!isWithin(absolute, root) || !isWithin(await realpath(absolute), await realpath(root))) throw new Error(`${label} escapes the source checkout`);
  return absolute;
}

export async function loadSelection(path, catalogs, root = ROOT) {
  const selectedPath = (file, label) => sourcePath(file, label, root);
  if (!path) return null;
  const selection = JSON.parse(await readFile(path, "utf8"));
  strictKeys(selection, ["version", "id", "platform", "tools", "commands", "skills", "hostSkills", "hostTools", "instructions", "variants", "rules"], "selection");
  if (selection.version !== 1 || typeof selection.id !== "string" || !selection.id.trim()) throw new Error("selection requires version 1 and a nonempty id");
  selection.platform = normalizePlatform(selection.platform ?? null);
  if (!selection.platform) throw new Error("selection requires an explicit platform");
  for (const kind of ["tools", "commands", "skills"]) {
    if (!Array.isArray(selection[kind]) || selection[kind].some((id) => typeof id !== "string" || !catalogs[kind].some((item) => item.id === id && (kind === "tools" || item.path)))) throw new Error(`selection ${kind} contains unknown or nonportable ids`);
    if (new Set(selection[kind]).size !== selection[kind].length) throw new Error(`selection ${kind} contains duplicate ids`);
  }
  const selectedIds = [...selection.tools, ...selection.commands, ...selection.skills];
  if (new Set(selectedIds).size !== selectedIds.length) throw new Error("selection contains conflicting artifact ids");
  for (const id of selection.tools) {
    const tool = catalogs.tools.find((item) => item.id === id);
    if (tool.platforms && !tool.platforms.includes(selection.platform)) throw new Error(`selected tool is incompatible with platform: ${id}`);
  }
  for (const kind of ["hostSkills", "hostTools"]) {
    selection[kind] ??= [];
    if (!Array.isArray(selection[kind])) throw new Error(`${kind} must be an array`);
    for (const item of selection[kind]) {
      strictKeys(item, ["id", "reason"], kind);
      if (typeof item.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(item.id) || typeof item.reason !== "string" || !item.reason.trim()) throw new Error(`${kind} requires exact ids and nonempty reasons`);
      if (selectedIds.includes(item.id) || Object.values(catalogs).flat().some((known) => known.id === item.id && (known.path || catalogs.tools.includes(known)))) throw new Error(`portable artifact cannot be a host-only exclusion: ${item.id}`);
    }
    if (new Set(selection[kind].map((item) => item.id)).size !== selection[kind].length) throw new Error(`${kind} contains duplicate ids`);
  }
  if (selection.hostSkills.some((item) => selection.hostTools.some((other) => other.id === item.id))) throw new Error("selection contains conflicting host exclusions");
  if (selection.rules !== undefined) {
    strictKeys(selection.rules, ["mode", "reason"], "rules");
    if (selection.rules.mode !== "host-owned" || typeof selection.rules.reason !== "string" || !selection.rules.reason.trim()) throw new Error("rules requires host-owned mode and a nonempty reason");
  }
  strictKeys(selection.instructions, ["profile", "path", "suffixPath", "requiredSkills"], "instructions");
  if (!Array.isArray(selection.instructions.requiredSkills) || new Set(selection.instructions.requiredSkills).size !== selection.instructions.requiredSkills.length || selection.instructions.requiredSkills.some((id) => !selection.skills.includes(id))) throw new Error("instructions.requiredSkills must declare unique selected skill dependencies");
  const profiles = JSON.parse(await readFile(join(root, "manifest", "profiles.json"), "utf8"));
  if (!profiles.profiles.some((item) => item.id === selection.instructions.profile)) throw new Error("selection instructions use an unknown profile");
  selection.instructions.source = await selectedPath(selection.instructions.path, "instructions.path");
  if (selection.instructions.suffixPath) selection.instructions.suffixSource = await selectedPath(selection.instructions.suffixPath, "instructions.suffixPath");
  selection.variants ??= {};
  strictKeys(selection.variants, ["commands", "skills", "tools"], "variants");
  for (const kind of ["commands", "skills", "tools"]) {
    const variants = selection.variants[kind] ?? {};
    strictKeys(variants, selection[kind], `variants.${kind}`);
    for (const [id, variant] of Object.entries(variants)) {
      strictKeys(variant, kind === "tools" ? ["skillPath", "routingPath", "registrySource", "reason"] : ["path", "reason"], `variant ${id}`);
      if (typeof variant.reason !== "string" || !variant.reason.trim()) throw new Error(`variant ${id} requires a reason`);
      if (kind === "tools") {
        if (variant.registrySource !== undefined) {
          const sources = JSON.parse(await readFile(join(root, "manifest", "sources.json"), "utf8")).sources;
          if (!sources.some((source) => source.id === variant.registrySource)) throw new Error(`variant ${id} registrySource must name a declared source`);
        }
        variant.skillSource = await selectedPath(variant.skillPath, `variant ${id} skillPath`);
        variant.routingSource = await selectedPath(variant.routingPath, `variant ${id} routingPath`);
      } else variant.source = await selectedPath(variant.path, `variant ${id}`);
    }
  }
  return selection;
}

export async function portablePackageFiles(root, prefix = "", checkout = ROOT) {
  if (!prefix && !isWithin(await realpath(root), await realpath(checkout))) throw new Error("package source escapes the checkout");
  const files = [];
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    if ((entry.name.startsWith(".") && entry.name !== ".impeccable") || entry.name === "__pycache__") continue;
    if (entry.name === ".impeccable" && !entry.isDirectory()) continue;
    if (prefix.split(sep).at(-1) === ".impeccable" && (entry.name !== "design.json" || !entry.isFile())) continue;
    const path = join(prefix, entry.name);
    // Directory symlinks and linked files are not traversed or distributed.
    if (entry.isDirectory()) files.push(...await portablePackageFiles(root, path, checkout));
    else if (entry.isFile() && !entry.name.endsWith(".pyc")) files.push(path);
  }
  return files.sort();
}

function optionalPathOption(name) {
  return option(name, { required: false });
}

function pathOptions(name) {
  const paths = [];
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] !== name) continue;
    if (!process.argv[index + 1]) throw new Error(`${name} requires a path`);
    paths.push(resolve(process.argv[index + 1]));
  }
  return paths;
}

function registryToolIds(text) {
  try {
    const registry = JSON.parse(text);
    if (Array.isArray(registry.tools)) return registry.tools.map((tool) => tool.id).filter(Boolean).sort();
  } catch {
    // Legacy YAML registries are handled below.
  }
  const tools = text.split(/^tools:\s*$/m)[1] ?? "";
  return [...tools.matchAll(/^  ([a-z0-9][a-z0-9-]*):\s*$/gmi)].map((match) => match[1]).sort();
}

function registryRecords(text, registryPath) {
  try {
    const registry = JSON.parse(text);
    if (Array.isArray(registry.tools)) {
      return registry.tools.map((tool) => ({
        ...tool,
        skill: tool.skill ? resolve(dirname(registryPath), tool.skill) : null,
        skill_symlink: tool.skill_symlink ? resolve(dirname(registryPath), tool.skill_symlink) : null,
      }));
    }
  } catch {
    // Legacy YAML registries are handled below.
  }
  const records = [];
  let current = null;
  let inTools = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^tools:\s*$/.test(line)) { inTools = true; continue; }
    if (!inTools) continue;
    const id = line.match(/^  ([a-z0-9][a-z0-9-]*):\s*$/i);
    if (id) {
      current = { id: id[1] };
      records.push(current);
      continue;
    }
    const field = line.match(/^    (binary|skill|skill_symlink):\s*(.*?)\s*$/);
    if (!field || !current) continue;
    const value = field[2].replace(/^(?:"(.*)"|'(.*)')$/, "$1$2");
    current[field[1]] = ["skill", "skill_symlink"].includes(field[1]) ? resolve(dirname(registryPath), value) : value;
  }
  return records;
}

async function readableStatus(path) {
  if (!path) return "not-declared";
  try {
    if (!(await stat(path)).isFile()) return "not-file";
    await access(path, fsConstants.R_OK);
    return "readable";
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) return "missing";
    throw error;
  }
}

async function auditRegistryContracts(records, requireDeclarations = false) {
  const detailed = records.some((record) => record.skill || record.skill_symlink);
  if (!detailed && !requireDeclarations) return [];
  return Promise.all(records.map(async (record) => {
    const routing = record.skill ? join(dirname(record.skill), "routing.md") : null;
    let linkStatus = "not-declared";
    let resolvedLink = null;
    if (record.skill_symlink) {
      try {
        const info = await lstat(record.skill_symlink);
        if (!info.isSymbolicLink()) linkStatus = "not-symlink";
        else {
          resolvedLink = await realpath(record.skill_symlink);
          linkStatus = await readableStatus(join(record.skill_symlink, "SKILL.md"));
        }
      } catch (error) {
        if (["ENOENT", "ENOTDIR"].includes(error.code)) linkStatus = "missing";
        else throw error;
      }
    }
    const skillStatus = await readableStatus(record.skill);
    const sameContract = skillStatus === "readable" && linkStatus === "readable"
      ? await realpath(record.skill) === await realpath(join(record.skill_symlink, "SKILL.md"))
      : null;
    return {
      id: record.id,
      skillPath: record.skill,
      skill: skillStatus,
      routingPath: routing,
      routing: await readableStatus(routing),
      skillSymlink: record.skill_symlink,
      resolvedLink,
      link: linkStatus,
      sameContract,
    };
  }));
}

async function auditInstructionBlock(instructions, selection, liveInstructions, verifiedTopics) {
  const candidates = [...instructions.matchAll(/<!--\s*agent-os\s*:\s*(?:start|end)\b/gi)];
  const starts = [...instructions.matchAll(/<!-- agent-os:start profile=([^\s>]+) -->/g)];
  const ends = [...instructions.matchAll(/<!-- agent-os:end -->/g)];
  if (candidates.length !== 2 || starts.length !== 1 || ends.length !== 1 || ends[0].index < starts[0].index) return { status: "malformed", profile: null };
  const profileId = starts[0][1];
  if (selection) {
    if (instructions.slice(0, starts[0].index).trim()) return { status: "preamble-mismatch", profile: profileId };
    if (profileId !== selection.instructions.profile) return { status: "profile-mismatch", profile: profileId };
    const normalize = (text) => text.replace(/\r\n/g, "\n").trim();
    const expected = await readFile(selection.instructions.source, "utf8");
    if (/<!--\s*agent-os\s*:/i.test(expected)) throw new Error("selected instruction source must contain a managed body without markers");
    const actual = instructions.slice(starts[0].index + starts[0][0].length, ends[0].index);
    const suffix = instructions.slice(ends[0].index + ends[0][0].length);
    const suffixMatch = selection.instructions.suffixSource ? normalize(suffix) === normalize(await readFile(selection.instructions.suffixSource, "utf8")) : !suffix.trim();
    return { status: normalize(actual) !== normalize(expected) ? "content-mismatch" : !suffixMatch ? "suffix-mismatch" : "match", profile: profileId, variant: selection.instructions.path, suffix: selection.instructions.suffixPath ?? null };
  }
  const profiles = JSON.parse(await readFile(join(ROOT, "manifest", "profiles.json"), "utf8"));
  const profile = profiles.profiles.find((item) => item.id === profileId);
  if (!profile) return { status: "unknown-profile", profile: profileId };
  const policies = JSON.parse(await readFile(join(ROOT, "manifest", "policies.json"), "utf8"));
  let expected;
  if (profileId === "guided-portable") {
    const { policyViews } = await import("../bootstrap/guide-policy.mjs");
    const { brief, topics } = await policyViews(ROOT, { policies, profiles });
    expected = brief;
    const directory = join(dirname(liveInstructions), "agent-os-topics");
    for (const [id, { text }] of topics) {
      const path = join(directory, id + ".md");
      try {
        const integrity = await regularPathStatus(path);
        if (integrity === "missing") return { status: "topic-missing", profile: profileId, topic: id };
        if (integrity !== "match" || await readFile(path, "utf8") !== text + "\n") {
          return { status: "topic-mismatch", profile: profileId, topic: id };
        }
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return { status: "topic-missing", profile: profileId, topic: id };
      }
    }
    verifiedTopics.push(...[...topics.values()].map(topic => topic.text));
  } else expected = (await Promise.all(profile.policies.map((id) => readFile(join(ROOT, policies.policies.find((item) => item.id === id).path), "utf8")))).map((text) => text.trim()).join("\n\n");
  const actual = instructions.slice(starts[0].index + starts[0][0].length, ends[0].index).trim();
  // Identity is explicitly machine-owned and may be appended by the renderer.
  const portable = actual.split("\n\n# Local Identity\n")[0];
  return { status: portable === expected ? "match" : "content-mismatch", profile: profileId };
}

async function commandIds(root) {
  if (await regularPathStatus(join(root, ".agent-os-probe")) === "root-mismatch") return [];
  const entries = await readdir(root, { withFileTypes: true });
  const ids = await Promise.all(entries.filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map(async (entry) => {
    try {
      const path = join(root, entry.name, "SKILL.md");
      if (!(await stat(path)).isFile()) return null;
      await access(path, fsConstants.R_OK);
      return entry.name;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }));
  return ids.filter(Boolean).sort();
}

async function auditSkillRootLinks(root) {
  if (await regularPathStatus(join(root, ".agent-os-probe")) === "root-mismatch") return [{ root, livePath: root, status: "root-mismatch", rawTarget: null, resolvedTarget: null }];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [{ root, livePath: root, status: "missing-root", rawTarget: null, resolvedTarget: null }];
    throw error;
  }
  return Promise.all(entries.filter((entry) => entry.isSymbolicLink()).map(async (entry) => {
    const livePath = join(root, entry.name);
    const rawTarget = await readlink(livePath);
    try {
      const resolvedTarget = await realpath(livePath);
      const entrypoint = await readableStatus(join(livePath, "SKILL.md"));
      return { root, id: entry.name, livePath, rawTarget, resolvedTarget, status: entrypoint === "readable" ? "ok" : "missing-entrypoint" };
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return { root, id: entry.name, livePath, rawTarget, resolvedTarget: null, status: "broken-target" };
      throw error;
    }
  }));
}

function skillName(content) {
  const frontmatter = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  if (!frontmatter) return null;
  const value = frontmatter.match(/^name:\s*(.+?)\s*$/m)?.[1]?.trim();
  return value?.replace(/^(?:"(.*)"|'(.*)')$/, "$1$2") || null;
}

async function disabledSkillPaths(configPath) {
  if (!configPath) return new Set();
  let content;
  try { content = await readFile(configPath, "utf8"); } catch (error) { if (error.code === "ENOENT") return new Set(); throw error; }
  const disabled = new Set();
  for (const block of content.split(/^\[\[skills\.config\]\]\s*$/m).slice(1)) {
    const section = block.split(/^\[\[?[^\]]+\]\]?\s*$/m)[0];
    if (!/^enabled\s*=\s*false\s*$/m.test(section)) continue;
    const rawPath = section.match(/^path\s*=\s*"([^"]+)"\s*$/m)?.[1];
    if (rawPath) disabled.add(resolve(rawPath));
  }
  return disabled;
}

async function skillRecords(root, disabled) {
  if (await regularPathStatus(join(root, ".agent-os-probe")) === "root-mismatch") return [];
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
  const candidates = [];
  for (const entry of entries) {
    if (!(entry.isDirectory() || entry.isSymbolicLink())) continue;
    const direct = join(root, entry.name, "SKILL.md");
    if (await readableStatus(direct) === "readable") candidates.push(direct);
    else if (entry.name.startsWith(".")) {
      let nested = [];
      try { nested = await readdir(join(root, entry.name), { withFileTypes: true }); } catch (error) { if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error; }
      for (const child of nested) if (child.isDirectory() || child.isSymbolicLink()) {
        const path = join(root, entry.name, child.name, "SKILL.md");
        if (await readableStatus(path) === "readable") candidates.push(path);
      }
    }
  }
  return Promise.all(candidates.map(async (path) => ({
    root,
    path,
    resolvedPath: await realpath(path),
    name: await regularPathStatus(path, { path: dirname(path) }) === "match" ? skillName(await readFile(path, "utf8")) : null,
    enabled: !disabled.has(resolve(path)),
  })));
}

async function auditSkillNames(roots, configPath) {
  const disabled = await disabledSkillPaths(configPath);
  const records = (await Promise.all(roots.map((root) => skillRecords(root, disabled)))).flat().filter((record) => record.name);
  const groups = new Map();
  for (const record of records.filter((item) => item.enabled)) {
    const normalized = record.name.normalize("NFKC").toLocaleLowerCase("en-US");
    groups.set(normalized, [...(groups.get(normalized) ?? []), record]);
  }
  const collisions = [...groups.entries()].flatMap(([normalizedName, entries]) => {
    const distinct = [...new Map(entries.map((entry) => [entry.resolvedPath, entry])).values()];
    return distinct.length > 1 ? [{ normalizedName, entries: distinct }] : [];
  }).sort((a, b) => a.normalizedName.localeCompare(b.normalizedName));
  const aliases = [...groups.entries()].flatMap(([normalizedName, entries]) => [...groupByResolvedPath(entries)].flatMap(([resolvedPath, aliasEntries]) => aliasEntries.length > 1 ? [{ normalizedName, resolvedPath, entries: aliasEntries }] : []));
  return { records, collisions, aliases, disabledPaths: [...disabled].sort() };
}

function groupByResolvedPath(entries) {
  const grouped = new Map();
  for (const entry of entries) grouped.set(entry.resolvedPath, [...(grouped.get(entry.resolvedPath) ?? []), entry]);
  return grouped;
}

function referencedSkillPaths(instructions, liveInstructions) {
  const home = dirname(dirname(liveInstructions));
  const paths = [];
  for (const match of instructions.matchAll(/`((?:~[\\/]|[A-Za-z]:[\\/]|\/|\\\\)[^`\n]*[\\/]skills[\\/][^`\n\\/]+[\\/]SKILL\.md)`/g)) {
    const path = /^~[\\/]/.test(match[1]) ? join(home, match[1].slice(2)) : resolve(match[1]);
    paths.push(path);
  }
  return [...new Set(paths)].sort();
}

function difference(left, right) {
  const other = new Set(right);
  return left.filter((item) => !other.has(item));
}

export function isWithin(target, root, pathApi = { relative, sep, isAbsolute }) {
  const path = pathApi.relative(root, target);
  return path === "" || (!pathApi.isAbsolute(path) && path !== ".." && !path.startsWith(`..${pathApi.sep}`));
}

async function auditCommands(liveRoot, commands, forbidRoot, strictSources = false) {
  if (await regularPathStatus(join(liveRoot, ".agent-os-probe")) === "root-mismatch") {
    return { resolvedRoot: null, hostSkillIds: [], sources: commands.map(command => ({ id: command.id, livePath: join(liveRoot, command.id, "SKILL.md"), status: "root-mismatch", forbidden: false })) };
  }
  const [resolvedRoot, resolvedForbiddenRoot] = await Promise.all([
    realpath(liveRoot),
    forbidRoot ? realpath(forbidRoot) : null,
  ]);
  const hostSkillIds = await commandIds(resolvedRoot);
  const sources = await Promise.all(commands.map(async (command) => {
    const path = join(resolvedRoot, command.id, "SKILL.md");
    const expectedPath = strictSources ? await sourcePath(command.path, `selected command ${command.id}`) : join(ROOT, command.path);
    const expected = await readFile(expectedPath, "utf8");
    try {
      const resolvedPath = await realpath(path);
      const integrity = await regularPathStatus(path, { path: dirname(path), target: strictSources ? dirname(expectedPath) : null });
      if (integrity !== "match") return { id: command.id, expectedPath: relative(ROOT, expectedPath), livePath: path, resolvedPath, status: integrity, forbidden: Boolean(resolvedForbiddenRoot && isWithin(resolvedPath, resolvedForbiddenRoot)) };
      const content = await readFile(resolvedPath, "utf8");
      return {
        id: command.id,
        expectedPath: relative(ROOT, expectedPath),
        livePath: path,
        resolvedPath,
        status: content === expected ? "match" : "content-mismatch",
        forbidden: Boolean(resolvedForbiddenRoot && isWithin(resolvedPath, resolvedForbiddenRoot)),
      };
    } catch (error) {
      if (error.code === "ENOENT") {
        return {
          id: command.id,
          expectedPath: relative(ROOT, expectedPath),
          livePath: path,
          resolvedPath: null,
          status: "missing",
          forbidden: false,
        };
      }
      throw error;
    }
  }));
  return { resolvedRoot, hostSkillIds, sources };
}

async function auditSkill(livePath, portablePath, strictSources = false) {
  if (!livePath) return { status: "missing", expectedPath: relative(ROOT, portablePath) };
  try {
    const integrity = await regularPathStatus(livePath, { path: dirname(livePath), target: strictSources ? dirname(portablePath) : null });
    if (integrity !== "match") return { livePath, expectedPath: relative(ROOT, portablePath), status: integrity };
    const [resolvedPath, liveContent, portableContent] = await Promise.all([
      realpath(livePath),
      readFile(livePath, "utf8"),
      readFile(portablePath, "utf8"),
    ]);
    return {
      livePath,
      resolvedPath,
      expectedPath: relative(ROOT, portablePath),
      status: liveContent === portableContent ? "match" : "content-mismatch",
    };
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return { livePath, expectedPath: relative(ROOT, portablePath), status: "missing" };
    throw error;
  }
}

function renderedToolSkill(id) {
  const result = spawnSync(process.execPath, [CLI, "render-tool", id], { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`could not render ${id}: ${result.stderr || result.stdout}`);
  return result.stdout;
}

async function auditRenderedTools(liveRoot, tools, registryContracts, variants = {}, strictSources = false) {
  if (!liveRoot) return [];
  return Promise.all(tools.map(async (tool) => {
    const livePath = join(liveRoot, tool.id, "SKILL.md");
    try {
      const routingPath = join(liveRoot, tool.id, "routing.md");
      for (const path of [livePath, routingPath]) {
        const integrity = await regularPathStatus(path);
        if (integrity !== "match") return { id: tool.id, livePath, routingPath, status: integrity };
      }
      const live = await readFile(livePath, "utf8");
      const routing = await readFile(routingPath, "utf8");
      const variant = variants[tool.id];
      const source = variant?.routingSource ?? join(ROOT, "templates", "local-tools", tool.id, "routing.md");
      const expectedRouting = await readFile(strictSources ? await sourcePath(relative(ROOT, source), `selected tool ${tool.id} routing`) : source, "utf8");
      const expectedSkill = variant ? await readFile(variant.skillSource, "utf8") : renderedToolSkill(tool.id);
      const registered = registryContracts.find((record) => record.id === tool.id && record.skillPath);
      if (registered && (await realpath(registered.skillPath) !== await realpath(livePath)
        || await realpath(registered.routingPath) !== await realpath(routingPath))) {
        return { id: tool.id, livePath, routingPath, status: "root-mismatch" };
      }
      return { id: tool.id, livePath, routingPath, status: live === expectedSkill && routing === expectedRouting ? "match" : "content-mismatch", ...(variant ? { variant: { skillPath: variant.skillPath, routingPath: variant.routingPath } } : {}) };
    } catch (error) {
      if (error.code === "ENOENT") return { id: tool.id, livePath, status: "missing" };
      throw error;
    }
  }));
}

async function auditPortableSkills(liveRoot, skills, includeCoreContracts = false) {
  if (!liveRoot) return [];
  const portable = skills.filter((skill) => skill.path && (includeCoreContracts || skill.disposition !== "portable-core-contract"));
  return Promise.all(portable.map(async (skill) => {
    const livePath = join(liveRoot, skill.id, "SKILL.md");
    const expectedDir = dirname(join(ROOT, skill.path));
    const requiredFiles = skill.requiredFiles ?? [];
    const packageFiles = includeCoreContracts && skill.includePackage ? await portablePackageFiles(expectedDir) : [];
    const seen = new Set();
    const fileNames = ["SKILL.md", ...requiredFiles, ...packageFiles].filter((file) => {
      const normalized = file.replace(/[\\/]/g, sep);
      if (seen.has(normalized)) return false;
      seen.add(normalized);
      return true;
    });
    const files = await Promise.all(fileNames.map(async (file) => {
      try {
        const expectedFile = file === "SKILL.md" && skill.variantPath ? join(ROOT, skill.variantPath) : join(expectedDir, file);
        const integrity = await regularPathStatus(join(liveRoot, skill.id, file), {
          path: join(liveRoot, skill.id), target: includeCoreContracts ? expectedDir : null,
        });
        if (integrity !== "match") return { file, status: integrity };
        if (includeCoreContracts) {
          const source = await sourcePath(relative(ROOT, expectedFile), `selected ${skill.id}/${file}`);
          const liveFile = await realpath(join(liveRoot, skill.id, file));
          if (!isWithin(liveFile, await realpath(join(liveRoot, skill.id))) || file !== "SKILL.md" && !isWithin(await realpath(source), await realpath(expectedDir))) return { file, status: "root-mismatch" };
        }
        const [live, expected] = await Promise.all([
          readFile(join(liveRoot, skill.id, file)),
          readFile(expectedFile),
        ]);
        return { file, status: live.equals(expected) ? "match" : "content-mismatch" };
      } catch (error) {
        if (error.code === "ENOENT") return { file, status: "missing" };
        throw error;
      }
    }));
    const status = files.some((file) => file.status === "root-mismatch") ? "root-mismatch" : files.some((file) => file.status === "missing") ? "missing"
      : files.some((file) => file.status === "content-mismatch") ? "content-mismatch" : "match";
    return { id: skill.id, livePath, files, status };
  }));
}

async function auditExactFile(livePath, expectedPath) {
  if (!livePath) return null;
  try {
    const integrity = await regularPathStatus(livePath);
    if (integrity !== "match") return { livePath, expectedPath: relative(ROOT, expectedPath), status: integrity };
    const [live, expected] = await Promise.all([readFile(livePath, "utf8"), readFile(expectedPath, "utf8")]);
    return { livePath, expectedPath: relative(ROOT, expectedPath), status: live === expected ? "match" : "content-mismatch" };
  } catch (error) {
    if (error.code === "ENOENT") return { livePath, expectedPath: relative(ROOT, expectedPath), status: "missing" };
    throw error;
  }
}

async function auditContextRule(liveHome) {
  let path = optionalPathOption("--live-context-rule");
  if (!path && liveHome) {
    let ledger;
    try { ledger = JSON.parse(await readFile(join(liveHome, ".agent-os", "state.json"), "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    const record = ledger?.managed?.find(item => item.id === "claude-code:context-rule");
    if (record) {
      path = join(liveHome, ".claude", "rules", "agent-os-context.md");
      if (resolve(record.path) !== resolve(path) || record.kind !== "file") return { livePath: path, status: "ownership-mismatch" };
    }
  }
  if (!path) return null;
  try {
    const integrity = await regularPathStatus(path);
    if (integrity !== "match") return { livePath: path, status: integrity };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { livePath: path, status: "missing" };
  }
  return auditExactFile(path, join(ROOT, "templates", "instructions", "context-route.md"));
}

async function main() {
  const selectionPath = optionalPathOption("--selection");
  const [toolsManifest, commandsManifest, skillsManifest] = await Promise.all(["tools", "commands", "skills"].map(async (name) => JSON.parse(await readFile(join(ROOT, "manifest", `${name}.json`), "utf8"))));
  const catalogs = { tools: toolsManifest.tools, commands: commandsManifest.commands, skills: skillsManifest.skills };
  const selection = await loadSelection(selectionPath, catalogs);
  const liveHome = optionalPathOption("--live-home") ?? (process.argv.includes("--windows-owner") ? homedir() : null);
  if (liveHome && selection?.platform !== "win32") throw new Error("the default Windows owner layout requires a Windows --selection");
  const livePath = (flag, path, required = true) => option(flag, { required: required && !liveHome }) ?? (liveHome ? join(liveHome, path) : null);
  const liveRegistry = livePath("--live-registry", ".agent-os/local-tools/registry.json");
  const liveCommands = livePath("--live-commands", ".codex/skills");
  const liveGoalPrompt = livePath("--live-goal-prompt", ".codex/skills/goal-prompt/SKILL.md", !selection || selection.skills.includes("goal-prompt"));
  const liveOrchestration = livePath("--live-orchestration", ".codex/skills/orchestration/SKILL.md", !selection || selection.skills.includes("orchestration"));
  const liveInstructions = livePath("--live-instructions", ".codex/AGENTS.md");
  const forbidRoot = option("--forbid-root", { required: false });
  const requestedPlatform = normalizePlatform(valueOption("--platform"));
  if (selection && requestedPlatform && requestedPlatform !== selection.platform) throw new Error("--platform conflicts with selection platform");
  const targetPlatform = requestedPlatform ?? selection?.platform ?? null;
  const liveToolRoot = livePath("--live-tool-root", ".agent-os/local-tools/tools", false);
  const liveSkillRoot = livePath("--live-skill-root", ".codex/skills", false);
  const liveSymlinkRoots = pathOptions("--live-symlink-root");
  const liveCodexConfig = optionalPathOption("--live-codex-config");
  const liveRules = optionalPathOption("--live-rules");
  const liveCtx7Hook = optionalPathOption("--live-ctx7-hook");
  const liveNoVerifyHook = optionalPathOption("--live-no-verify-hook");
  const liveCtx7Test = optionalPathOption("--live-ctx7-test");
  if (selection && (!liveToolRoot || !liveSkillRoot)) throw new Error("selection requires --live-tool-root and --live-skill-root for exact contract verification");
  const variantPath = (kind, id, fallback) => selection?.variants[kind]?.[id]?.source ?? join(ROOT, fallback);
  const instructionIntegrity = await regularPathStatus(liveInstructions);
  const registryIntegrity = await regularPathStatus(liveRegistry);
  const [registryText, instructions, inventory, portableCorePolicy, goalPromptAudit, orchestrationAudit] = await Promise.all([
    registryIntegrity === "match" ? readFile(liveRegistry, "utf8") : "",
    instructionIntegrity === "match" ? readFile(liveInstructions, "utf8") : "",
    readFile(join(ROOT, "manifest", "inventory-dispositions.json"), "utf8"),
    readFile(join(ROOT, "policies", "core.md"), "utf8"),
    !selection || selection.skills.includes("goal-prompt") ? auditSkill(liveGoalPrompt, variantPath("skills", "goal-prompt", "skills/goal-prompt/SKILL.md"), Boolean(selection)) : { status: "not-selected" },
    !selection || selection.skills.includes("orchestration") ? auditSkill(liveOrchestration, variantPath("skills", "orchestration", "skills/orchestration/SKILL.md"), Boolean(selection)) : { status: "not-selected" },
  ]);
  const liveTools = registryToolIds(registryText);
  const registryContracts = await auditRegistryContracts(registryRecords(registryText, liveRegistry), Boolean(selection));
  const allTools = catalogs.tools.filter((tool) => (!selection || selection.tools.includes(tool.id)) && (!targetPlatform || !tool.platforms || tool.platforms.includes(targetPlatform)));
  const portableTools = allTools.map((tool) => tool.id).sort();
  const exclusions = selection ? selection.hostTools : JSON.parse(inventory).twin?.excludedLiveTools ?? [];
  const exclusionIds = exclusions.map((item) => item.id).sort();
  const missingTools = difference(liveTools, [...portableTools, ...exclusionIds]);
  const extraTools = difference(portableTools, liveTools);
  const portableCommands = catalogs.commands.filter((item) => item.path && (!selection || selection.commands.includes(item.id))).map((item) => ({ ...item, path: selection?.variants.commands?.[item.id]?.path ?? item.path }));
  const selectedSkills = catalogs.skills.filter((item) => !selection || selection.skills.includes(item.id)).map((item) => ({ ...item, variantPath: selection?.variants.skills?.[item.id]?.path }));
  const commandAudit = await auditCommands(liveCommands, portableCommands, forbidRoot, Boolean(selection));
  const roots = [...new Set([liveCommands, liveSkillRoot, ...liveSymlinkRoots].filter(Boolean))];
  const [toolAudit, skillAudit, ctx7Audit, noVerifyAudit, ctx7TestAudit, rootLinkGroups, skillNames] = await Promise.all([
    auditRenderedTools(liveToolRoot, allTools, registryContracts, selection?.variants.tools, Boolean(selection)),
    auditPortableSkills(liveSkillRoot, selectedSkills, Boolean(selection)),
    auditExactFile(liveCtx7Hook, join(ROOT, "templates", "hooks", "ctx7-guard", "ctx7_guard.py")),
    auditExactFile(liveNoVerifyHook, join(ROOT, "templates", "hooks", "block-no-verify", "block_no_verify.sh")),
    auditExactFile(liveCtx7Test, join(ROOT, "templates", "hooks", "ctx7-guard", "tests", "test_ctx7_guard.py")),
    Promise.all(roots.map(auditSkillRootLinks)),
    auditSkillNames(roots, liveCodexConfig),
  ]);
  const skillLinks = rootLinkGroups.flat();
  let rulesAudit = selection?.rules?.mode === "host-owned" ? { status: "host-owned", reason: selection.rules.reason, ...(liveRules ? { livePath: liveRules } : {}) } : null;
  if (liveRules && !rulesAudit) {
    const expected = `${[...new Set(allTools.map((tool) => tool.binary))].sort().map((binary) => `prefix_rule(pattern=["${binary}"], decision="allow")`).join("\n")}\n`;
    try {
      const integrity = await regularPathStatus(liveRules);
      rulesAudit = { livePath: liveRules, status: integrity !== "match" ? integrity : (await readFile(liveRules, "utf8")) === expected ? "match" : "content-mismatch" };
    } catch (error) {
      if (error.code === "ENOENT") rulesAudit = { livePath: liveRules, status: "missing" };
      else throw error;
    }
  }
  const portableCommandIds = portableCommands.map((item) => item.id).sort();
  const dispositionGroups = JSON.parse(inventory).skillGroups ?? [];
  const excludedLiveSkills = selection ? selection.hostSkills : JSON.parse(inventory).twin?.excludedLiveSkills ?? [];
  const knownHostSkills = new Set([
    ...portableCommandIds,
    ...liveTools,
    ...selectedSkills.map((skill) => skill.id),
    ...(!selection ? dispositionGroups.flatMap((group) => group.skills ?? []) : []),
    ...excludedLiveSkills.map((skill) => skill.id),
  ]);
  const ignoredHostSkills = commandAudit.hostSkillIds.filter((id) => knownHostSkills.has(id) && !portableCommandIds.includes(id));
  const discoveredHostSkills = selection ? [...new Set((await Promise.all(roots.map(commandIds))).flat())] : commandAudit.hostSkillIds;
  const uncoveredHostSkills = discoveredHostSkills.filter((id) => !knownHostSkills.has(id));
  // Include deferred rules only after verifying every installed topic byte for byte.
  const verifiedTopics = [];
  const instructionBlock = instructionIntegrity === "match" ? await auditInstructionBlock(instructions, selection, liveInstructions, verifiedTopics)
    : { status: instructionIntegrity, profile: null };
  const completeInstructions = [instructions, ...verifiedTopics].join("\n");
  const instructionSkillPaths = await Promise.all(referencedSkillPaths(completeInstructions, liveInstructions).map(async (path) => ({ path, status: await readableStatus(path) })));
  const instructionPresent = /^#+\s+(?:Agent OS )?Twin Synchronization\s*$/mi.test(completeInstructions);
  const normalizedInstructions = completeInstructions.replace(/\s+/g, " ").toLowerCase();
  const requiredTwinSyncPhrases = ["commit the intended agent os mirror change locally", "push it to the configured agent os `origin`", "never force-push or push unrelated project work"];
  const missingTwinSyncPhrases = requiredTwinSyncPhrases.filter((phrase) => !normalizedInstructions.includes(phrase));
  const requiredOrchestrationPhrases = [
    "persistent, thread-scoped objective", "does not by itself require orchestration",
    "run independently actionable implementation, testing and review tracks in parallel",
    "unless a concrete reason makes that ineffective or unsafe",
    "parallel feature writers use isolated worktrees or disjoint mutable surfaces",
    "never impose one production writer for the whole project",
    "unless explicitly requested or required by an actual dependency",
    "serialize conflicts, not the project", "revisit the exception when the constraint changes",
    "do not create filler tasks or layers merely to fill agent slots",
    "respect actual concurrency, model and worker-type restrictions",
    "do not impose an arbitrary fixed cap on independent codex pages or cli sessions",
    "continuously identify the highest-leverage current blocker",
    "keep one writer per shared mutable surface in a checkout and sequence only conflicts",
    "the lead owns integration", "never claim a model or delegation occurred",
    "worker output is evidence", "not a replacement goal",
    "do not create user-visible tasks merely to split a goal",
    "when delegated work requires another owner to integrate, review, verify, unblock, or continue it",
    "do not notify the lead for self-contained work",
    "do not send duplicate status messages",
    "report the undelivered handoff as a blocker",
    "select each assignment's model and reasoning effort deliberately when the runtime supports it",
    "do not dispatch new work to gpt-5.6 models", "choose gpt-6.3 astra",
    "only gpt-6.3 astra (`gpt-6.3-astra`) may design or code important systems that govern our work",
    "recheck pending and active assignments when this rule changes",
    "choose gpt-6.3 astra (`gpt-6.3-astra`) at medium",
    "neither model is preferred",
    "switch only the affected chat in either direction",
    "gpt-6.1 sol (`gpt-6.1-sol`) at high",
    "immediately ask its lead or another authorized chat",
    "report unavailable settings instead of substituting an unapproved model",
    "never select ultra", "prefer fresh worker context",
    "ask the human and wait for explicit approval of the concrete target/action",
    "broad run approval, agent-drafted goals, supervisor technical review, worker recommendations and os/uac prompts do not grant this authority",
  ];
  // A declared host variant is protected by exact full-body and routed-asset
  // equality. Legacy phrase checks belong to the default source profile, whose
  // activation/model/completion policy can deliberately differ from that host.
  const missingOrchestrationPhrases = selection ? [] : requiredOrchestrationPhrases.filter((phrase) => !normalizedInstructions.includes(phrase));
  const requiredWorkflowSummaryPhrases = ["reusable workflow updates", "only when the task actually added or changed", "omit this item or section entirely", "never emit negative placeholders"];
  const requiredCorePolicyPhrases = ["frequent small, coherent commits", "use `fallacy-check` quietly"];
  const requiredCompletionPhrases = ["merging into the repository's default branch and pushing that branch are mandatory completion steps", "a pushed feature branch alone is not completion", "honor explicit draft, pr-only, local-only, or no-push requests", "never bypass protections, force-push, or include unrelated work"];
  const requiredCapabilityVerificationPhrases = ["verify the current installed interface and authoritative documentation", "distinguish what the product can do from what the current policy", "never claim a capability is impossible from assumption alone"];
  const normalizedPortableCore = portableCorePolicy.replace(/\s+/g, " ").toLowerCase();
  const missingLiveWorkflowSummaryPhrases = requiredWorkflowSummaryPhrases.filter((phrase) => !normalizedInstructions.includes(phrase));
  const missingLiveCorePolicyPhrases = selection ? [] : requiredCorePolicyPhrases.filter((phrase) => !normalizedInstructions.includes(phrase));
  const missingPortableCorePolicyPhrases = requiredCorePolicyPhrases.filter((phrase) => !normalizedPortableCore.includes(phrase));
  const missingLiveCapabilityVerificationPhrases = selection ? [] : requiredCapabilityVerificationPhrases.filter((phrase) => !normalizedInstructions.includes(phrase));
  const missingPortableCapabilityVerificationPhrases = requiredCapabilityVerificationPhrases.filter((phrase) => !normalizedPortableCore.includes(phrase));
  const missingLiveCompletionPhrases = selection ? [] : requiredCompletionPhrases.filter((phrase) => !normalizedInstructions.includes(phrase));
  const missingPortableCompletionPhrases = requiredCompletionPhrases.filter((phrase) => !normalizedPortableCore.includes(phrase));
  const failures = [];
  if (registryIntegrity !== "match") failures.push(`live registry ${registryIntegrity}`);
  const contextRule = await auditContextRule(liveHome);
  if (contextRule && contextRule.status !== "match") failures.push(`independent Claude context rule: ${contextRule.status}`);
  if (missingTools.length) failures.push(`live tools missing from Agent OS: ${missingTools.join(", ")}`);
  if (extraTools.length) failures.push(`Agent OS tools absent from live registry: ${extraTools.join(", ")}`);
  for (const source of commandAudit.sources) {
    if (source.status === "missing") failures.push(`portable command missing from host skill root: ${source.id}`);
    if (source.status === "content-mismatch") failures.push(`portable command content mismatch: ${source.id}`);
    if (source.status === "root-mismatch") failures.push(`portable command root-mismatch: ${source.id}`);
    if (source.forbidden) failures.push(`portable command resolves under forbidden root: ${source.id} -> ${source.resolvedPath}`);
  }
  for (const source of toolAudit) if (source.status !== "match") failures.push(`portable tool contract ${source.status}: ${source.id}`);
  for (const source of skillAudit) if (source.status !== "match") failures.push(`portable skill ${source.status}: ${source.id} (${source.files.filter((file) => file.status !== "match").map((file) => `${file.file}: ${file.status}`).join(", ")})`);
  for (const source of registryContracts) {
    if (source.skill !== "readable") failures.push(`registered tool skill ${source.skill}: ${source.id}`);
    if (source.routing !== "readable") failures.push(`registered tool routing ${source.routing}: ${source.id}`);
    if (source.link !== "readable") failures.push(`registered tool skill link ${source.link}: ${source.id}`);
    if (source.sameContract === false) failures.push(`registered tool competing contract roots: ${source.id}`);
  }
  for (const link of skillLinks) if (link.status !== "ok") failures.push(`host skill symlink ${link.status}: ${link.livePath}`);
  for (const collision of skillNames.collisions) failures.push(`enabled live skill name collision: ${collision.normalizedName} (${collision.entries.map((entry) => entry.path).join(", ")})`);
  if (uncoveredHostSkills.length) failures.push(`live skills missing from Agent OS inventory: ${uncoveredHostSkills.join(", ")}`);
  for (const reference of instructionSkillPaths) if (reference.status !== "readable") failures.push(`live instruction skill path ${reference.status}: ${reference.path}`);
  if (rulesAudit && !["match", "host-owned"].includes(rulesAudit.status)) failures.push(`generated Agent OS rules ${rulesAudit.status}`);
  if (ctx7Audit && ctx7Audit.status !== "match") failures.push(`ctx7 hook ${ctx7Audit.status}`);
  if (noVerifyAudit && noVerifyAudit.status !== "match") failures.push(`no-verify hook ${noVerifyAudit.status}`);
  if (ctx7TestAudit && ctx7TestAudit.status !== "match") failures.push(`ctx7 hook test ${ctx7TestAudit.status}`);
  if (!["match", "not-selected"].includes(goalPromptAudit.status)) failures.push("live goal-prompt content mismatch");
  if (!["match", "not-selected"].includes(orchestrationAudit.status)) failures.push("live orchestration skill content mismatch");
  if (!instructionPresent) failures.push("live global instructions are missing the Agent OS twin rule");
  if (instructionBlock.status !== "match") failures.push(`live managed instruction block ${instructionBlock.status}`);
  if (missingTwinSyncPhrases.length) failures.push(`live global instructions are missing Agent OS publish policy phrases: ${missingTwinSyncPhrases.join(", ")}`);
  if (missingOrchestrationPhrases.length) failures.push(`live global instructions are missing orchestration policy phrases: ${missingOrchestrationPhrases.join(", ")}`);
  if (missingLiveWorkflowSummaryPhrases.length) failures.push(`live global instructions are missing conditional workflow-summary phrases: ${missingLiveWorkflowSummaryPhrases.join(", ")}`);
  if (missingLiveCorePolicyPhrases.length) failures.push(`live global instructions are missing commit-hygiene phrases: ${missingLiveCorePolicyPhrases.join(", ")}`);
  if (missingPortableCorePolicyPhrases.length) failures.push(`portable core policy is missing commit-hygiene phrases: ${missingPortableCorePolicyPhrases.join(", ")}`);
  if (missingLiveCapabilityVerificationPhrases.length) failures.push(`live global instructions are missing capability-verification phrases: ${missingLiveCapabilityVerificationPhrases.join(", ")}`);
  if (missingPortableCapabilityVerificationPhrases.length) failures.push(`portable core policy is missing capability-verification phrases: ${missingPortableCapabilityVerificationPhrases.join(", ")}`);
  if (missingLiveCompletionPhrases.length) failures.push(`live global instructions are missing mandatory completion policy phrases: ${missingLiveCompletionPhrases.join(", ")}`);
  if (missingPortableCompletionPhrases.length) failures.push(`portable core policy is missing mandatory completion policy phrases: ${missingPortableCompletionPhrases.join(", ")}`);
  const report = {
    ok: failures.length === 0,
    platform: targetPlatform,
    selection: selection ? { id: selection.id, source: relative(ROOT, selectionPath), skills: selection.skills, commands: selection.commands, tools: selection.tools } : null,
    liveTools,
    portableTools,
    exclusions,
    excludedLiveSkills,
    registryContracts,
    commandRoot: commandAudit.resolvedRoot,
    portableCommandIds,
    commandSources: commandAudit.sources,
    goalPrompt: goalPromptAudit,
    orchestration: orchestrationAudit,
    toolContracts: toolAudit,
    portableSkills: skillAudit,
    skillLinks,
    skillNames,
    uncoveredHostSkills,
    instructionSkillPaths,
    instructionBlock,
    contextRule,
    rules: rulesAudit,
    ctx7Hook: ctx7Audit,
    noVerifyHook: noVerifyAudit,
    ctx7HookTest: ctx7TestAudit,
    ignoredHostSkills,
    failures,
  };
  console.log(JSON.stringify(report, null, 2));
  if (failures.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`twin-audit: ${error.message}`);
    process.exitCode = 1;
  });
}

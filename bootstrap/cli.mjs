#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import { access, chmod, lstat, mkdir, readFile, readdir, readlink, realpath, rename, rm, rmdir, stat, symlink, writeFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadSelection as readSelection, sourcePath as checkedSource, portablePackageFiles } from "../scripts/twin-audit.mjs";

import { applyTransaction, recoverRelease, transactionId, withReleaseLock } from "./recovery.mjs";
import { automationCatalog } from "./automation-catalog.mjs";

// The process handles one command. Only release can select a different data
// checkout. JS imports remain relative to this trusted installer.
let REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = (path, label) => checkedSource(path, label, REPO_ROOT);
const loadSelection = (path, catalogs) => readSelection(path, catalogs, REPO_ROOT);
const MANIFEST_NAMES = [
  "commands",
  "compatibility",
  "inventory-dispositions",
  "packs",
  "policies",
  "profiles",
  "schema-version",
  "secrets",
  "skills",
  "sources",
  "tools",
];
const MANIFEST_FILENAMES = {
  secrets: "secret-requirements",
};
const START_PREFIX = "<!-- agent-os:start";
const END_MARKER = "<!-- agent-os:end -->";
const LIVE_CUTOVER_COMMAND_IDS = ["add", "commands", "teach", "trunk-finish"];
const LEGACY_COMMAND_IDS = ["add", "commands", "trunk-finish"];
const LEGACY_GUIDANCE = "Consuming repos should use `.agents/skills` as the canonical repo-local skill root; `agent-system/skills` is only the upstream source for reusable global assets.";
const PREVIOUS_CUTOVER_GUIDANCE = "Consuming repos should use `.agents/skills` as the canonical repo-local skill root; Agent OS is the canonical portable source for reusable global assets.";
const CUTOVER_GUIDANCE = "Read project instructions before editing. Use `.agents/skills` as the canonical repo-local skill root; Agent OS is the portable source for reusable global assets. Keep repo-specific overrides in the consuming repo.";

// These are portable *templates*, not machine configuration. Every selected
// tool receives the same complete section structure, with only safe command
// examples and placeholders for private data roots.
const TOOL_CONTRACTS = {
  rea: { root: "<caller-selected artifacts and task-local Evidence outputs; no login required>", preflight: ["rea --version", "rea --help", "rea capabilities --json"], reads: ["rea inspect-artifact /absolute/path/to/artifact --json", "rea analyze-javascript-application /absolute/path/to/app --source-path relative/file.js --json", "rea inspect-macho /absolute/path/to/binary --json (macOS)"], writes: ["Local Evidence export/extraction only to an exact task-owned destination", "Target execution, runtime attachment, debugger/Frida scripts, UI/browser scenarios, adb actions, patching and annotation require task authority for the exact target and effects", "Setup, MCP registration, provider installation, update and uninstall are separate requested maintenance actions"], limits: "Static inspection is available without Hopper/Ghidra/IDA; deep decompilation needs a configured provider. Node ^22.23.4, ^24.22.1 or >=26.12.1 is required. Platform and optional-provider support varies; npm may leave optional Frida install scripts disabled. CLI-only use does not require upstream skill or MCP registration readiness.", fix: "Inspect the named command's --help and rea capabilities --json. Use scoped rea doctor --target /absolute/path when useful; audit-wide doctor also checks optional engines and unconfigured clients. Keep missing capabilities explicit and do not install providers or change accounts implicitly." },
  asc: { root: "<user-owned ASC profile/config and system keychain>", preflight: ["asc version", "asc --help", "asc auth status --validate", "asc auth doctor"], reads: ["asc apps list --output json"], writes: ["Uploads, TestFlight distribution/invitations, review submissions, releases, pricing, deletion, and account changes only with exact app/resource IDs and requested action", "Inspect command help, use a supported dry run when available, and read back remote state after each write"], limits: "Apple developer account permissions and API coverage apply. Apple Ads, StoreKit credentials, and web sessions are separate integrations; do not infer authorization for them.", fix: "Use supported auth status/doctor with sanitized output; resolve the intended account through Agent Vault or user-owned login. Never inspect keychain/config contents or enable debug output to recover credentials." },
  birdclaw: { root: "<user-home>/.birdclaw", preflight: ["birdclaw --help"], reads: ["birdclaw sync", "birdclaw search --json --max 20"], writes: ["Explicit tweet, reply, DM, mute, or block command only after exact user intent"], limits: "Archive freshness and available history depend on the user's own account sync.", fix: "Complete the tool's supported login locally; never inspect its cookie or database files." },
  discrawl: { root: "<tool-owned Discord archive>", preflight: ["discrawl --help"], reads: ["discrawl sync --full", "discrawl search <query>"], writes: ["Supported discrawl send only with an exact channel and message"], limits: "A full archive sync is required before answering from Discord data.", fix: "Use the tool's documented account setup; do not expose a bot token." },
  "instagram-cli": { root: "<user-home>/.instagram-cli", preflight: ["instagram-cli --version", "instagram-cli auth whoami"], reads: ["instagram-cli inbox --output json --limit 20"], writes: ["instagram-cli send/reply only with exact thread and content"], limits: "There is intentionally no Instagram website or browser-automation fallback.", fix: "The user must run instagram-cli auth login locally when the session is absent or expired." },
  notcrawl: { root: "<tool-owned Notion archive>", preflight: ["notcrawl status --json"], reads: ["notcrawl sync --source desktop", "notcrawl search <query>"], writes: ["notcrawl publish --push only with an exact remote target and push intent"], limits: "Sync/export/share can change a local archive; publishing is never implicit.", fix: "Configure an independently created vault record or supported desktop/API access." },
  notion: { root: "<no local archive; service API>", preflight: ["notion auth status"], reads: ["notion search <query>", "notion blocks children <id>"], writes: ["notion create/append only with exact page/database target and content"], limits: "The command needs an independently supplied vault environment; 404 can mean the integration was not shared.", fix: "Create the named vault requirement and share the target with the new user's integration." },
  obsidian: { root: "<configured user-owned Obsidian vault>", preflight: ["obsidian --help"], reads: ["obsidian search <query>", "obsidian read <note>"], writes: ["Specific create/edit/append only after an explicit note target"], limits: "The vault is read-only by default and its contents are never migrated by Agent OS.", fix: "Set the non-secret vault path in Agent OS config after the user chooses one." },
  opencap: { root: "<tool-owned OpenCap state>", preflight: ["opencap record status"], reads: ["opencap record status"], writes: ["opencap record start/stop/share/edit only for the exact requested window or display"], limits: "Screen Recording and optional account access are human checkpoints.", fix: "Grant the narrow macOS permission in System Settings and complete the supported login manually." },
  opencli: { root: "<tool-owned browser bridge state>", preflight: ["opencli doctor", "opencli profile list"], reads: ["opencli doctor", "opencli twitter bookmark-folders -f json", "opencli twitter bookmark-folder <folder-id> --limit 1000 -f json", "opencli twitter bookmarks --limit 1000 -f json (only when the authenticated folder index fails; label results corpus-wide)"], writes: ["Browser/UI mutation only with exact target and action"], limits: "Cookies, browser profiles, extension permissions, and traces are never inspected or copied. Do not invent a bookmark-folder ID when X returns a folder-index error.", fix: "Install/enable the supported bridge and select a user-owned browser profile manually." },
  peekaboo: { root: "<macOS accessibility and screen state>", preflight: ["peekaboo --help"], reads: ["peekaboo list windows"], writes: ["UI automation only with a clear target and task authority"], limits: "Read-only inspection is preferred; Accessibility/Screen Recording stay user-controlled.", fix: "Grant only the required macOS privacy permission in System Settings." },
  "rdt-cli": { root: "<tool-owned browser-session state>", preflight: ["rdt --help"], reads: ["rdt search <query> --json --max 20"], writes: ["Comment, vote, save, subscribe, or account changes only with exact target/action"], limits: "Browser credentials are opaque and must never be inspected.", fix: "Connect the user's own supported browser session manually." },
  remindctl: { root: "<Apple Reminders database>", preflight: ["remindctl --help"], reads: ["remindctl list"], writes: ["Create/update/complete/delete only with exact list, reminder, date, and action", "Native Urgent is unsupported. Use an alarm when timing matters and leave priority unset unless the user explicitly requests a supported priority"], limits: "Results can lag native state and access requires macOS permission.", fix: "Grant Reminders access in System Settings, then verify in the native app." },
  spogo: { root: "<tool-owned Spotify session>", preflight: ["spogo auth status"], reads: ["spogo now-playing"], writes: ["Playback, queue, device, library, playlist, and volume changes only on exact request"], limits: "Player changes are visible remote writes and browser credentials remain opaque.", fix: "Complete the supported user login or browser import locally." },
  "twitter-cli": { root: "<tool-owned browser-session state>", preflight: ["twitter --help"], reads: ["twitter search <query> --json --max 20"], writes: ["Post/reply/quote/delete/like/follow only with exact target and content"], limits: "Use Birdclaw for historical archive work; do not print auth diagnostics.", fix: "Connect a user-owned browser session through the tool's documented flow." },
  wacli: { root: "<tool-owned WhatsApp linked-device state>", preflight: ["wacli --help"], reads: ["wacli --read-only --json doctor"], writes: ["Send, reaction, archive, pin, group/channel, or account mutation only with exact target/action"], limits: "Linked-device sessions are user-owned and must never be read from disk.", fix: "Link the user's own device through the supported interactive flow." },
  wacrawl: { root: "<WhatsApp Desktop local archive>", preflight: ["wacrawl sync"], reads: ["wacrawl sync", "wacrawl search <query>"], writes: ["None: this integration is archive read-only"], limits: "Sync before answering unless the user opts out or asks only about setup.", fix: "Install WhatsApp Desktop and let the user establish their own archive." },
  xurl: { root: "<tool-owned X API configuration>", preflight: ["xurl --help"], reads: ["xurl --help"], writes: ["Any authenticated action only with exact target/content"], limits: "OAuth configuration is user-owned; never use inline credentials or verbose auth output.", fix: "Complete the supported OAuth setup locally." },
  "yt-dlp": { root: "<user-selected download destination>", preflight: ["yt-dlp --version"], reads: ["yt-dlp --no-playlist --skip-download <single-public-url>"], writes: ["A single authorized --no-playlist download to an explicit destination"], limits: "No cookies, login, proxy, geo-bypass, background, or bulk retrieval.", fix: "Install from a reviewed source and use only public, authorized media." },
  youtube: { root: "<no local data; existing OpenCLI browser session>", preflight: ["youtube --help", "opencli doctor"], reads: ["youtube inspect <single-YouTube-url>", "youtube watch-later --limit 20"], writes: ["youtube save <single-YouTube-url> --yes only with exact user intent"], limits: "The built-in Watch Later list is browser-only; this wrapper never reads cookies or session files.", fix: "Build the reviewed local wrapper, enable the OpenCLI Browser Bridge, and sign into YouTube in the selected user-owned browser profile." },
};

const TOOL_DETAILS = {
  rea: "Use REA only when the user invokes $rea or explicitly asks to use REA. Ordinary reverse-engineering requests do not activate it; keep the CLI available on demand. Install the official pinned package with npm install --global rea-agents@7.1.0; binary rea is on the package-manager PATH. Read sibling routing.md for exact scope and safety. CLI-first use needs no account, API key, upstream setup or MCP registration. Use --json plus --filter-output for bounded structured output; --token-limit cannot be combined with --json. Preserve Evidence provenance, hashes, confidence and limitations; inferred pseudocode is not original source. On-demand upstream references: https://github.com/morluto/rea/tree/main/docs. Updates require a reviewed new pin and refreshed contract.",
  asc: "App Store Connect CLI upstream: https://github.com/rorkai/App-Store-Connect-CLI. Reviewed install route: brew install asc; installation is deliberate and no version is pinned yet. Use asc version and command help before relying on flags. Prefer explicit JSON and bounded queries supported by current help; do not paginate an entire account by default. Check the intended profile and stable app ID before writes. Agent Vault requirements: ASC_KEY_ID, ASC_ISSUER_ID for team keys, and one of ASC_PRIVATE_KEY_PATH, ASC_PRIVATE_KEY, or ASC_PRIVATE_KEY_B64. ASC_KEY_TYPE selects team or individual; individual keys omit issuer ID. Inject credentials through the vault, never inline secret values or copy .p8 files into repositories. ASC_PROFILE selects stored credentials and changes environment resolution; avoid mixing sources, and use ASC_STRICT_AUTH=true when appropriate. Never automatically bypass keychain or create repo-local credential config. Upstream enables command telemetry by default; ASC_TELEMETRY_DISABLED=1 or DO_NOT_TRACK=1 disables it.",
  birdclaw: "Check archive db stats; use cached whois/search/links and exact date ranges. Sync again after a requested remote write.",
  discrawl: "Run a full sync before archive answers and after supported writes; prefer concise summaries over raw private messages.",
  "instagram-cli": "Use fresh bounded inbox JSON and returned thread IDs. Mark-seen/download are writes. Never use the Instagram website or browser automation.",
  notcrawl: "Use status/doctor before selecting a sync source. Exports mutate local output; publish --push needs exact remote intent and never writes back to Notion.",
  notion: "Use only the new user's vault requirement. A 404 usually means the target was not shared with the integration.",
  obsidian: "Configured vault paths are user-owned. Search/read/backlinks are reads; create, append, rename, move, and delete are exact-target writes.",
  opencap: "Check status first; prefer named windows. Event-log milestones, and only stop/share/edit/delete requested recordings.",
  opencli: "Run doctor/profile list; browser commands operate on a selected logged-in profile and extensions are manual checkpoints. For a named X bookmark folder, list folders, match the requested name, then fetch that folder. If the authenticated folder index returns X's bookmarkFoldersSlice 404, mine `opencli twitter bookmarks --limit 1000 -f json` instead and explicitly label the result corpus-wide rather than folder-attributed; never inspect cookies, storage, or traces to bypass the failure.",
  peekaboo: "Run permissions and inspect apps/windows first. UI clicks, typing, menus, clipboard, and dialogs need clear authority.",
  "rdt-cli": "Keep requests bounded and sequential; short indexes require a fresh listing. Exports use task-local paths and interactions require exact target/text.",
  remindctl: "Use JSON and read back writes. Native Urgent is unsupported: use an alarm when timing matters and leave priority unset unless the user explicitly requests a supported priority. Native Reminders UI is freshest for Today/current/subtasks; never use it for calendar events.",
  spogo: "Check auth and bound search/history. Playback, queue/device/library/playlist/volume/shuffle/repeat are user-visible writes.",
  "twitter-cli": "Prefer Birdclaw for history. Use bounded YAML/JSON and never verbose diagnostics; verify requested live writes with narrow reads.",
  wacli: "Use JSON and --read-only for exploration. Sends, reactions, account/group/channel and state mutations need exact intent.",
  wacrawl: "Read-only archive tooling: sync before answers; never write into the app container or expose archive/backup data.",
  xurl: "Check auth without inline values or verbose mode. API mutations, DMs, media, and app actions are exact-intent writes.",
  "yt-dlp": "Inspect one public URL with --no-playlist. Every output needs source, scope, and destination; never use cookies or bypasses.",
  youtube: "Use yt-dlp only for metadata; use the wrapper only for explicit Watch Later saves. Require --yes for non-interactive writes and report success only after the checkbox is selected.",
};

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function exists(target) {
  try {
    await access(target, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function readText(target, fallback) {
  const hasFallback = arguments.length >= 2;
  try {
    return await readFile(target, "utf8");
  } catch (error) {
    if (error.code === "ENOENT" && hasFallback) return fallback;
    throw error;
  }
}

async function readJson(target) {
  return JSON.parse(await readText(target));
}

async function loadBundle() {
  const bundle = {};
  for (const name of MANIFEST_NAMES) {
    const filename = MANIFEST_FILENAMES[name] ?? name;
    bundle[name] = await readJson(join(REPO_ROOT, "manifest", `${filename}.json`));
  }
  bundle.package = await readJson(join(REPO_ROOT, "package.json"));
  return bundle;
}

function byId(items) {
  return new Map(items.map((item) => [item.id, item]));
}

function duplicates(items) {
  const seen = new Set();
  const repeated = new Set();
  for (const item of items) {
    if (seen.has(item.id)) repeated.add(item.id);
    seen.add(item.id);
  }
  return [...repeated];
}

async function validateBundle(bundle) {
  const errors = [];
  const warnings = [];
  const collections = {
    commands: bundle.commands.commands,
    packs: bundle.packs.packs,
    policies: bundle.policies.policies,
    profiles: bundle.profiles.profiles,
    skills: bundle.skills.skills,
    sources: bundle.sources.sources,
    tools: bundle.tools.tools,
  };

  for (const [name, items] of Object.entries(collections)) {
    if (!Array.isArray(items)) {
      errors.push(`${name} must be an array`);
      continue;
    }
    for (const duplicate of duplicates(items)) errors.push(`duplicate ${name} id: ${duplicate}`);
  }

  const profiles = byId(collections.profiles);
  const packs = byId(collections.packs);
  const policies = byId(collections.policies);
  const commands = byId(collections.commands);
  const skills = byId(collections.skills);
  const sources = byId(collections.sources);
  const tools = byId(collections.tools);

  if (!profiles.has(bundle.profiles.defaultProfile)) errors.push("default profile does not exist");

  for (const profile of collections.profiles) {
    for (const pack of profile.packs ?? []) if (!packs.has(pack)) errors.push(`profile ${profile.id} references missing pack ${pack}`);
    for (const policy of profile.policies ?? []) if (!policies.has(policy)) errors.push(`profile ${profile.id} references missing policy ${policy}`);
  }

  for (const pack of collections.packs) {
    for (const tool of [...(pack.tools ?? []), ...(pack.optionalTools ?? [])]) if (!tools.has(tool)) errors.push(`pack ${pack.id} references missing tool ${tool}`);
    for (const command of [...(pack.commands ?? []), ...(pack.optionalCommands ?? [])]) if (!commands.has(command)) errors.push(`pack ${pack.id} references missing command ${command}`);
    for (const skill of pack.skills ?? []) if (!skills.has(skill)) errors.push(`pack ${pack.id} references missing skill ${skill}`);
  }

  for (const tool of collections.tools) {
    if (!sources.has(tool.source)) errors.push(`tool ${tool.id} references missing source ${tool.source}`);
    if (!tool.binary || !tool.purpose || !tool.safety) errors.push(`tool ${tool.id} is missing routing fields`);
    if (!TOOL_CONTRACTS[tool.id]) errors.push(`tool ${tool.id} has no portable template`);
    if (!(await exists(join(REPO_ROOT, "templates", "local-tools", tool.id, "routing.md")))) errors.push(`tool ${tool.id} has no routing contract`);
  }

  for (const id of Object.keys(TOOL_CONTRACTS)) if (!tools.has(id)) errors.push(`portable template ${id} has no tool manifest`);

  for (const source of collections.sources) {
    if (!source.pin) errors.push(`source ${source.id} has no pin or explicit unresolved marker`);
    if (source.automation !== "disabled") warnings.push(`source ${source.id} enables automation; review required`);
  }

  for (const item of [...collections.commands, ...collections.policies, ...collections.skills]) {
    if (!item.path) continue;
    const target = join(REPO_ROOT, item.path);
    if (!(await exists(target))) errors.push(`${item.id} path does not exist: ${item.path}`);
  }

  const inventory = bundle["inventory-dispositions"];
  for (const item of [...(inventory.hooks ?? []), ...(inventory.automationTemplates ?? []), ...(inventory.referenceOnly ?? [])]) {
    if (!item.id || !item.disposition) errors.push("inventory item is missing id or disposition");
    if (item.path && !(await exists(join(REPO_ROOT, item.path)))) errors.push(`inventory path does not exist: ${item.path}`);
  }

  if (bundle["schema-version"].manifestSchema !== 1) errors.push("unsupported manifest schema");
  if (bundle["schema-version"].statusSchema !== 2) errors.push("unsupported status schema");
  return { errors, warnings };
}

function parseArgs(argv) {
  const result = { _: [] };
  const valueFlags = new Set(["--receipt", "--source-root", "--transaction-id", "--profile", "--packs", "--hosts", "--home", "--state-dir", "--codex-home", "--claude-home", "--config", "--tools", "--vault-dir", "--age-recipient", "--legacy-root", "--kind", "--root", "--helper", "--host-contract", "--revision", "--plan-digest", "--handoff-unselected", "--verification-url"]);
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith("--")) {
      result._.push(value);
      continue;
    }
    if (value.startsWith("--adopt-matching-instructions=")) {
      throw new Error("use the literal --adopt-matching-instructions flag only on a reviewed manual release");
    }
    if (valueFlags.has(value)) {
      if (index + 1 >= argv.length) throw new Error(`${value} requires a value`);
      result[value.slice(2)] = argv[index + 1];
      index += 1;
    } else {
      result[value.slice(2)] = true;
    }
  }
  return result;
}

function splitList(value) {
  if (!value) return null;
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function ensureUnder(base, target, label) {
  const normalizedBase = resolve(base);
  const normalizedTarget = resolve(target);
  if (normalizedTarget !== normalizedBase && !normalizedTarget.startsWith(`${normalizedBase}${sep}`)) {
    throw new Error(`${label} must remain under the selected home directory`);
  }
  return normalizedTarget;
}

async function resolveContext(bundle, options, preferState = false) {
  const userHome = resolve(options.home ?? homedir());
  const stateDir = ensureUnder(userHome, options["state-dir"] ?? join(userHome, ".agent-os"), "state directory");
  const statePath = join(stateDir, "state.json");
  const ledgerPath = await managedPathInfo(statePath, "file");
  if (ledgerPath.status === "drift") throw new Error("managed-state ledger must be a regular file without symlink ancestors");
  const previousState = await readJson(statePath).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

  const persistedContract = previousState?.hostContract;
  const contractSelector = options["host-contract"] ?? persistedContract?.path;
  if (Object.hasOwn(options, "host-contract") && (typeof contractSelector !== "string" || !contractSelector.trim())) throw new Error("--host-contract requires a nonempty repository-relative selector");
  if (persistedContract && (typeof persistedContract.path !== "string" || !persistedContract.path || typeof persistedContract.digest !== "string")) throw new Error("invalid persisted host contract; refusing a broader default profile");
  const contractPath = contractSelector ? await sourcePath(contractSelector, "--host-contract") : null;
  const hostContract = contractPath ? await loadSelection(contractPath, { tools: bundle.tools.tools, commands: bundle.commands.commands, skills: bundle.skills.skills }) : null;
  if (hostContract && hostContract.platform !== platform()) throw new Error("host contract platform does not match this host");
  if (hostContract && (options.packs || options.tools || options.safe || options.profile && options.profile !== hostContract.instructions.profile)) throw new Error("host contract cannot be combined with a different profile, packs, tools or --safe");
  const hostContractPath = contractPath ? relative(REPO_ROOT, contractPath).split(sep).join("/") : null;
  const profileId = hostContract?.instructions.profile ?? options.profile ?? (preferState ? previousState?.profile : null) ?? (platform() === "win32" ? "windows-suite" : bundle.profiles.defaultProfile);
  const profile = bundle.profiles.profiles.find((item) => item.id === profileId);
  if (!profile) throw new Error(`unknown profile: ${profileId}`);

  const requestedPacks = hostContract ? [] : options.safe ? ["core"] : splitList(options.packs) ?? (preferState ? previousState?.packs : null) ?? profile.packs;
  const packMap = byId(bundle.packs.packs);
  const packs = requestedPacks.map((id) => {
    const pack = packMap.get(id);
    if (!pack) throw new Error(`unknown pack: ${id}`);
    return pack;
  });

  const hostMap = new Map(bundle.compatibility.hosts.map((item) => [item.id, item]));
  const persistedHosts = persistedContract?.hosts;
  if (persistedHosts !== undefined && (!Array.isArray(persistedHosts) || !persistedHosts.length || new Set(persistedHosts).size !== persistedHosts.length || persistedHosts.some((id) => !hostMap.has(id)))) throw new Error("invalid persisted host contract hosts; refusing to change its scope");
  const explicitHosts = splitList(options.hosts);
  if (persistedContract && !persistedHosts && !explicitHosts && options["host-contract"] && previousState.hosts?.length > 1) throw new Error("legacy host contract has no saved host scope; review and supply --hosts with --host-contract");
  const requestedHosts = explicitHosts ?? persistedHosts ?? (preferState || persistedContract ? previousState?.hosts : null) ?? profile.defaultHosts;
  if (hostContract && (!requestedHosts.length || new Set(requestedHosts).size !== requestedHosts.length)) throw new Error("host contract requires at least one unique host");
  const hosts = requestedHosts.map((id) => {
    const host = hostMap.get(id);
    if (!host) throw new Error(`unknown host: ${id}`);
    return host;
  });

  const codexHome = ensureUnder(userHome, options["codex-home"] ?? join(userHome, ".codex"), "Codex home");
  const claudeHome = ensureUnder(userHome, options["claude-home"] ?? join(userHome, ".claude"), "Claude home");
  const configPath = options.config ? resolve(options.config) : join(stateDir, "config.json");
  const config = await readJson(configPath).catch((error) => {
    if (error.code === "ENOENT") return {};
    throw error;
  });

  const localToolsRoot = join(stateDir, "local-tools");
  const vaultDir = ensureUnder(userHome, options["vault-dir"] ?? join(stateDir, "vault"), "vault directory");
  const context = { bundle, options, userHome, stateDir, statePath, previousState, profile, packs, hosts, codexHome, claudeHome, localToolsRoot, vaultDir, configPath, config, hostContract, hostContractPath };
  if (hostContract) {
    context.hostContractDigest = await hostContractFingerprint(context);
    context.hostContractDrift = Boolean(persistedContract && (persistedContract.path !== hostContractPath || persistedContract.digest !== context.hostContractDigest
      || persistedHosts && JSON.stringify(persistedHosts) !== JSON.stringify(hosts.map(host => host.id))));
    if (context.hostContractDrift && !options["host-contract"]) throw new Error("host contract source or selection drifted; review and explicitly select --host-contract before updating");
  }
  return context;
}

function selectedToolCandidates(context) {
  if (context.hostContract) return context.bundle.tools.tools.filter((tool) => context.hostContract.tools.includes(tool.id));
  const ids = new Set(context.packs.flatMap((pack) => pack.tools ?? []));
  return context.bundle.tools.tools.filter((tool) => ids.has(tool.id));
}

function selectedTools(context) {
  return selectedToolCandidates(context).filter((tool) => !tool.platforms || tool.platforms.includes(platform()));
}

function platformExcludedTools(context) {
  return selectedToolCandidates(context).filter((tool) => tool.platforms && !tool.platforms.includes(platform()));
}

function selectedSkills(context) {
  if (context.hostContract) return context.bundle.skills.skills.filter((skill) => context.hostContract.skills.includes(skill.id));
  const ids = new Set(context.packs.flatMap((pack) => pack.skills ?? []));
  // A portable contract can document a host adapter without replacing that
  // adapter. The vault skill is deliberately local because its paths and
  // encryption identity are machine-owned.
  return context.bundle.skills.skills.filter((skill) => ids.has(skill.id) && skill.path && skill.disposition !== "portable-core-contract");
}

function selectedCommands(context) {
  if (context.hostContract) return context.bundle.commands.commands.filter((command) => context.hostContract.commands.includes(command.id));
  const ids = new Set(context.packs.flatMap((pack) => pack.commands ?? []));
  return context.bundle.commands.commands.filter((command) => ids.has(command.id) && command.path && command.selectedByDefault);
}

async function packageFiles(root, prefix = "") {
  return portablePackageFiles(root, prefix, REPO_ROOT);
}

function launcherPath(context) {
  return join(context.userHome, ".local", "bin", platform() === "win32" ? "agent-os.cmd" : "agent-os");
}

function canonicalLauncherTarget() {
  return join(REPO_ROOT, "bin", platform() === "win32" ? "agent-os.cmd" : "agent-os");
}

// Resolve the existing portion of a future link's parent, including macOS's
// standard /var alias, before computing a relative path out of that directory.
async function launcherLinkTarget(path) {
  if (await symlinkAncestor(path)) return relative(dirname(path), canonicalLauncherTarget());
  let parent = dirname(path);
  const missing = [];
  while (true) {
    try { return relative(join(await realpath(parent), ...missing), canonicalLauncherTarget()); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      const next = dirname(parent);
      if (next === parent) throw error;
      missing.unshift(relative(next, parent));
      parent = next;
    }
  }
}

function renderWindowsLauncher() {
  return `@echo off\r\nnode "${join(REPO_ROOT, "bootstrap", "cli.mjs")}" %*\r\nexit /b %errorlevel%\r\n`;
}

async function guidedViews(context) {
  if (context.hostContract || context.profile.id !== "guided-portable") return null;
  const { policyViews } = await import("./guide-policy.mjs");
  return policyViews(REPO_ROOT, context.bundle);
}

async function renderInstructionBlock(context, views) {
  if (context.hostContract) {
    const body = (await readText(context.hostContract.instructions.source)).replace(/\r\n/g, "\n").trim();
    if (/<!--\s*agent-os\s*:/i.test(body)) throw new Error("host instruction source must contain a body without managed markers");
    return `${START_PREFIX} profile=${context.profile.id} -->\n\n${body}\n\n${END_MARKER}`;
  }
  const policyMap = byId(context.bundle.policies.policies);
  const sections = [];
  if (views === undefined) views = await guidedViews(context);
  if (views) sections.push(views.brief);
  else for (const policyId of context.profile.policies) {
    const policy = policyMap.get(policyId);
    sections.push((await readText(join(REPO_ROOT, policy.path))).trim());
  }
  const identity = context.config.identity ?? {};
  if (identity.addressAs || identity.occasionalPraise) {
    sections.push(["# Local Identity", identity.addressAs ? `- Address the user as: ${identity.addressAs}` : null, identity.occasionalPraise ? `- Occasional praise preference: ${identity.occasionalPraise}` : null].filter(Boolean).join("\n"));
  }
  const start = `${START_PREFIX} profile=${context.profile.id} -->`;
  return `${start}\n\n${sections.join("\n\n")}\n\n${END_MARKER}`;
}

function extractBlock(content) {
  const startIndex = content.indexOf(START_PREFIX);
  const endIndex = content.indexOf(END_MARKER);
  if (startIndex === -1 && endIndex === -1) return null;
  if (startIndex === -1 || endIndex === -1 || endIndex < startIndex
      || content.indexOf(START_PREFIX, startIndex + START_PREFIX.length) !== -1
      || content.indexOf(END_MARKER, endIndex + END_MARKER.length) !== -1) throw new Error("malformed or ambiguous Agent OS managed block");
  const end = endIndex + END_MARKER.length;
  return { start: startIndex, end, text: content.slice(startIndex, end) };
}

function mergeBlock(content, block) {
  const existing = extractBlock(content);
  if (!existing) return `${content.trimEnd()}${content.trim() ? "\n\n" : ""}${block}\n`;
  return `${content.slice(0, existing.start)}${block}${content.slice(existing.end)}`;
}

function removeBlock(content) {
  const existing = extractBlock(content);
  if (!existing) return content;
  const before = content.slice(0, existing.start).trimEnd();
  const after = content.slice(existing.end).trimStart();
  return [before, after].filter(Boolean).join("\n\n") + (before || after ? "\n" : "");
}

function renderToolSkill(tool, source) {
  const contract = TOOL_CONTRACTS[tool.id];
  if (!contract) throw new Error(`missing portable tool contract for ${tool.id}`);
  const auth = tool.auth.join(", ");
  return `---\nname: ${tool.id}\ndescription: ${tool.purpose}\ninstall_source: ${source.kind}:${source.locator}\nsource_pin: ${source.pin}\n---\n\n# ${tool.id}\n\nThis managed template routes Agent OS to the upstream \`${tool.binary}\` binary after the user has deliberately installed it. Binary presence does not prove authentication. Read sibling \`routing.md\` before operation; it preserves detailed workflow, freshness and write safeguards. Verify examples against current installed help before relying on flags.\n\n## Setup and configuration\n\nInstall only through the reviewed source plan. Configuration path: ${contract.root}. This is a placeholder for the new user's user-owned data root; authentication is never copied.\n\n## Tool-specific workflow\n\n${TOOL_DETAILS[tool.id]}\n\n## Data and authentication\n\n- Data root: ${contract.root}\n- Authentication: ${auth}\n- Credential rule: Never inspect or expose credential/session stores, or copy/migrate private archives and app state. Requested bounded archive/content reads through the supported tool are allowed; Agent OS never imports the underlying state.\n\n## Preflight\n\n${contract.preflight.map((command) => `- \`${command}\``).join("\n")}\n\n## Freshness\n\n${tool.freshness}\n\n## Bounded reads and freshness operations\n\nArchive sync may update local output and follows the declared freshness policy.\n\n${contract.reads.map((command) => `- \`${command}\``).join("\n")}\n\n## Guarded writes\n\n${contract.writes.map((command) => `- ${command}`).join("\n")}\n\n${tool.safety}\n\n## Limitations\n\n${contract.limits}\n\n## Troubleshooting\n\n${contract.fix}\n`;
}

function managedRecord(previousState, path) {
  return previousState?.managed?.find((item) => item.path === path) ?? null;
}

async function symlinkAncestor(path) {
  const ancestors = [];
  for (let current = dirname(resolve(path)); ; current = dirname(current)) {
    ancestors.push(current);
    if (dirname(current) === current) break;
  }
  // Check parents before descendants so inspection never traverses a rejected
  // parent link on its way to a supposedly managed child.
  for (const current of ancestors.reverse()) {
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) {
        // macOS exposes standard temporary/config roots through these exact
        // system aliases. They are not a redirected package or state folder.
        const systemAlias = platform() === "darwin" && ["/var", "/tmp", "/etc"].includes(current)
          && await realpath(current) === `/private${current}`;
        if (!systemAlias) return current;
      } else if (!info.isDirectory()) return current;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return null;
}

async function managedPathInfo(path, kind) {
  try {
    if (await symlinkAncestor(path)) return { status: "drift", reason: "refusing target through symlink ancestor" };
    const info = await lstat(path);
    if (kind === "symlink" ? !info.isSymbolicLink() : !info.isFile()) {
      return { status: "drift", reason: kind === "symlink" ? "expected a symlink" : "expected a regular file, not a symlink or directory" };
    }
    return { status: "ok", info };
  } catch (error) {
    if (error.code === "ENOENT") return { status: "missing" };
    if (["ENOTDIR", "ELOOP"].includes(error.code)) return { status: "drift", reason: "managed path has an invalid ancestor" };
    throw error;
  }
}

// A checkout-linked skill is managed at its discovery link, never by adopting
// files through that link (which would let update/uninstall mutate the source).
async function canonicalSourceLink(path, sourceRoot, id, context) {
  if (await symlinkAncestor(path)) return null;
  let info;
  try { info = await lstat(path); } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!info.isSymbolicLink()) return null;
  let target;
  try { target = await realpath(path); } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) return null;
    throw error;
  }
  if (target !== await realpath(sourceRoot)) {
    // A release can relocate a recorded source link only to the same path in
    // the candidate. Ordinary updates keep their existing adoption semantics.
    if (context?.options._[0] !== "release") return null;
    const previous = managedRecord(context.previousState, path);
    const launcher = launcherPath(context);
    const priorLauncher = managedRecord(context.previousState, launcher);
    if (previous?.kind !== "symlink" || previous.id !== id || !priorLauncher?.linkTarget
      || previous.linkTarget !== await readlink(path)) return null;
    const priorRoot = dirname(dirname(resolve(dirname(launcher), priorLauncher.linkTarget)));
    const expected = join(priorRoot, relative(REPO_ROOT, sourceRoot));
    if (target !== await realpath(expected).catch(() => null)) return null;
    return { kind: "symlink", path, linkTarget: sourceRoot, id };
  }
  return { kind: "symlink", path, linkTarget: await readlink(path), canonicalSource: target, id };
}

async function classifyOperation(operation, previousState, adoptExisting = false) {
  const integrity = await managedPathInfo(operation.path, operation.kind);
  if (integrity.status === "drift") return { ...operation, status: "conflict", reason: integrity.reason };
  if (operation.kind === "symlink") {
    let currentTarget = null;
    let currentKind = null;
    try {
      const info = await lstat(operation.path);
      currentKind = info.isSymbolicLink() ? "symlink" : "other";
      if (currentKind === "symlink") currentTarget = await readlink(operation.path);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const previous = managedRecord(previousState, operation.path);
    if (currentKind === "other") return { ...operation, status: "conflict", reason: "destination is not ledger-owned", currentTarget };
    if (currentKind === "symlink" && !previous) {
      if (!adoptExisting) return { ...operation, status: "conflict", reason: "destination is not ledger-owned", currentTarget };
      let resolvedTarget = null;
      try { resolvedTarget = await realpath(operation.path); } catch { /* a broken link is not adoptable */ }
      if (currentTarget !== operation.linkTarget && (!operation.adoptableTarget || resolvedTarget !== operation.adoptableTarget)) {
        return { ...operation, status: "conflict", reason: "adoption only permits the declared legacy target", currentTarget };
      }
      return { ...operation, status: currentTarget === operation.linkTarget ? "adopt" : "replace-adopted-link", currentTarget };
    }
    if (currentKind === "symlink" && previous?.linkTarget !== currentTarget) return { ...operation, status: "conflict", reason: "managed symlink drifted", currentTarget };
    if (currentKind === "symlink") {
      try { await realpath(operation.path); }
      catch (error) {
        if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) return { ...operation, status: "conflict", reason: "managed symlink target is missing or invalid", currentTarget };
        throw error;
      }
    }
    return { ...operation, status: currentTarget === operation.linkTarget ? "unchanged" : "create", currentTarget };
  }
  const current = await readText(operation.path, null);
  const previous = managedRecord(previousState, operation.path);
  if (operation.kind === "managed-block") {
    let existingBlock;
    try { existingBlock = current === null ? null : extractBlock(current); }
    catch (error) { return { ...operation, status: "conflict", reason: error.message }; }
    if (existingBlock && !previous) return { ...operation, status: "conflict", reason: "unowned Agent OS block exists", current };
    if (existingBlock && previous?.blockHash !== hash(existingBlock.text)) return { ...operation, status: "conflict", reason: "managed block drifted", current };
    const next = mergeBlock(current ?? "", operation.block);
    return { ...operation, status: current === next ? "unchanged" : current === null ? "create" : "update", current, next };
  }

  if (current !== null && !previous) {
    if (adoptExisting && current === operation.content) {
      const ancestor = await symlinkAncestor(operation.path);
      if (ancestor) return { ...operation, status: "conflict", reason: `refusing to adopt a file through symlink ancestor: ${ancestor}`, current };
      return { ...operation, status: "adopt", current, next: operation.content };
    }
    return { ...operation, status: "conflict", reason: "destination is not ledger-owned", current };
  }
  if (current !== null && previous?.hash !== hash(current)) return { ...operation, status: "conflict", reason: "managed file drifted", current };
  return { ...operation, status: current === operation.content ? "unchanged" : current === null ? "create" : "update", current, next: operation.content };
}

function renderRegistry(tools, context = null) {
  const discoveryHome = context?.hosts.some((host) => host.id === "codex") ? context.codexHome : context?.claudeHome;
  return `${JSON.stringify({ version: 1, architecture: "agent-os-managed-local-tools", root: "tools", tools: tools.map((tool) => ({ id: tool.id, binary: tool.binary, skill: `tools/${tool.id}/SKILL.md`, ...(context?.hostContract ? { skill_symlink: relative(context.localToolsRoot, join(discoveryHome, "skills", tool.id)).split(sep).join("/") } : {}), data_root: TOOL_CONTRACTS[tool.id].root, auth: tool.auth, source: context?.hostContract?.variants.tools?.[tool.id]?.registrySource ?? tool.source, removable: false })) }, null, 2)}\n`;
}

function renderAllowRules(tools) {
  return `${[...new Set(tools.map((tool) => tool.binary))].sort().map((binary) => `prefix_rule(pattern=["${binary}"], decision="allow")`).join("\n")}\n`;
}

function selectedSource(context, kind, id, fallback) {
  return context.hostContract?.variants[kind]?.[id]?.source ?? join(REPO_ROOT, fallback);
}

async function selectedCommandSource(context, command) {
  const path = selectedSource(context, "commands", command.id, command.path);
  return context.hostContract ? sourcePath(relative(REPO_ROOT, path), `selected command ${command.id}`) : path;
}

async function selectedText(context, path, label, optional = false) {
  if (context.hostContract) {
    if (optional) {
      try { await lstat(path); }
      catch (error) { if (error.code === "ENOENT") return null; throw error; }
    }
    path = await sourcePath(relative(REPO_ROOT, path), label);
  }
  return optional ? readText(path, null) : readText(path);
}

async function skillFiles(skill) {
  return [...new Set([...(skill.includePackage ? await packageFiles(dirname(join(REPO_ROOT, skill.path))) : ["SKILL.md"]), ...(skill.requiredFiles ?? [])].map((file) => file.replace(/[\\/]/g, sep)))].sort();
}

async function selectedSkillText(context, skill, file) {
  const packageRoot = dirname(join(REPO_ROOT, skill.path));
  const path = file === "SKILL.md" ? selectedSource(context, "skills", skill.id, skill.path) : join(packageRoot, file);
  if (!context.hostContract) return readText(path);
  await sourcePath(relative(REPO_ROOT, path), `selected ${skill.id}/${file}`);
  const location = relative(await realpath(packageRoot), await realpath(path));
  if (file !== "SKILL.md" && (location === ".." || location.startsWith(`..${sep}`) || isAbsolute(location))) throw new Error(`selected package asset escapes its source root: ${skill.id}/${file}`);
  const bytes = await readFile(path);
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error(`selected package asset requires a binary copy contract: ${skill.id}/${file}`);
  return text;
}

async function hostContractFingerprint(context) {
  const selection = context.hostContract;
  const tools = selectedTools(context);
  const contents = [
    ["selection", await readText(join(REPO_ROOT, context.hostContractPath))],
    ["renderer", { version: context.bundle.package.version, source: hash(await readFile(fileURLToPath(import.meta.url))) }],
    ["selected-hosts", context.hosts],
    ["selected-metadata", { tools, commands: selectedCommands(context), skills: selectedSkills(context) }],
    ["registry", renderRegistry(tools, context)],
    ["allow-rules", selection.rules?.mode === "host-owned" ? null : renderAllowRules(tools)],
    ["instructions", await renderInstructionBlock(context)],
  ];
  if (selection.instructions.suffixSource) contents.push(["suffix", await readText(selection.instructions.suffixSource)]);
  for (const skill of selectedSkills(context)) {
    for (const file of await skillFiles(skill)) contents.push([`skill:${skill.id}:${file}`, await selectedSkillText(context, skill, file)]);
  }
  for (const command of selectedCommands(context)) contents.push([`command:${command.id}`, await readText(await selectedCommandSource(context, command))]);
  const sourceMap = byId(context.bundle.sources.sources);
  for (const tool of tools) {
    const variant = selection.variants.tools?.[tool.id];
    contents.push([`tool:${tool.id}`, variant ? await readText(variant.skillSource) : renderToolSkill(tool, sourceMap.get(tool.source))]);
    contents.push([`routing:${tool.id}`, await selectedText(context, variant?.routingSource ?? join(REPO_ROOT, "templates", "local-tools", tool.id, "routing.md"), `selected tool ${tool.id} routing`)]);
    contents.push([`metadata:${tool.id}`, await selectedText(context, join(REPO_ROOT, "templates", "local-tools", tool.id, "agents", "openai.yaml"), `selected tool ${tool.id} metadata`, true)]);
  }
  return hash(JSON.stringify(contents));
}

function hostContractState(context) {
  return context.hostContract ? { hostContract: { path: context.hostContractPath, digest: context.hostContractDigest, hosts: context.hosts.map((host) => host.id) } } : {};
}

async function buildPlan(context, preserveUnselected = true) {
  const operations = [];
  const views = await guidedViews(context);
  const block = await renderInstructionBlock(context, views);
  // A separately configured Claude profile can opt into the shared context CLI
  // without adopting Codex's instruction body, suffix, permissions or skills.
  const rulePath = join(context.claudeHome, "rules", "agent-os-context.md");
  if (context.options["claude-context-rule"] || (!context.hostContract && managedRecord(context.previousState, rulePath)?.id === "claude-code:context-rule")) {
    operations.push({ id: "claude-code:context-rule", kind: "file", path: rulePath, content: await readText(join(REPO_ROOT, "templates", "instructions", "context-route.md")) });
  }
  const tools = selectedTools(context);
  const sourceMap = byId(context.bundle.sources.sources);
  operations.push({ kind: "file", path: join(context.localToolsRoot, "registry.json"), content: renderRegistry(tools, context), id: "local-tools:registry" });
  const launcher = launcherPath(context);
  if (platform() === "win32") operations.push({ kind: "file", path: launcher, content: renderWindowsLauncher(), id: "agent-os:launcher" });
  else operations.push({ kind: "symlink", path: launcher, linkTarget: await launcherLinkTarget(launcher), adoptableTarget: canonicalLauncherTarget(), id: "agent-os:launcher" });
  for (const tool of tools) {
    const variant = context.hostContract?.variants.tools?.[tool.id];
    operations.push({ kind: "file", path: join(context.localToolsRoot, "tools", tool.id, "SKILL.md"), content: variant ? await readText(variant.skillSource) : renderToolSkill(tool, sourceMap.get(tool.source)), id: `local-tools:tool:${tool.id}` });
    operations.push({ kind: "file", path: join(context.localToolsRoot, "tools", tool.id, "routing.md"), content: await selectedText(context, variant?.routingSource ?? join(REPO_ROOT, "templates", "local-tools", tool.id, "routing.md"), `selected tool ${tool.id} routing`), id: `local-tools:routing:${tool.id}` });
    const agentMetadata = await selectedText(context, join(REPO_ROOT, "templates", "local-tools", tool.id, "agents", "openai.yaml"), `selected tool ${tool.id} metadata`, true);
    if (agentMetadata !== null) operations.push({ kind: "file", path: join(context.localToolsRoot, "tools", tool.id, "agents", "openai.yaml"), content: agentMetadata, id: `local-tools:agent-metadata:${tool.id}` });
  }
  for (const host of context.hosts) {
    const hostHome = host.id === "codex" ? context.codexHome : context.claudeHome;
    // Write the complete detail set before the instruction block references it.
    if (views) {
      for (const [id, { text }] of views.topics) {
        operations.push({ kind: "file", id: `${host.id}:topic:${id}`,
          path: join(hostHome, "agent-os-topics", `${id}.md`), content: text + "\n" });
      }
    }
    if (context.hostContract) {
      const suffix = context.hostContract.instructions.suffixSource ? (await readText(context.hostContract.instructions.suffixSource)).replace(/\r\n/g, "\n").trim() : "";
      operations.push({ kind: "file", path: join(hostHome, host.instructionFile), content: `${block}${suffix ? `\n\n${suffix}` : ""}\n`, id: `${host.id}:instructions` });
    } else operations.push({ kind: "managed-block", path: join(hostHome, host.instructionFile), block, id: `${host.id}:instructions` });

    for (const skill of selectedSkills(context)) {
      const source = join(REPO_ROOT, skill.path);
      const sourceRoot = dirname(source);
      const sourceLink = context.hostContract?.variants.skills?.[skill.id] ? null : await canonicalSourceLink(join(hostHome, host.skillDirectory, skill.id), sourceRoot, `${host.id}:skill-link:${skill.id}`, context);
      if (sourceLink) {
        operations.push(sourceLink);
        continue;
      }
      const files = await skillFiles(skill);
      for (const file of files) {
        operations.push({ kind: "file", path: join(hostHome, host.skillDirectory, skill.id, file), content: await selectedSkillText(context, skill, file), id: `${host.id}:skill:${skill.id}:${file}` });
      }
    }
    for (const tool of tools) {
      const path = join(hostHome, host.skillDirectory, tool.id);
      operations.push({ kind: "symlink", path, linkTarget: relative(dirname(path), join(context.localToolsRoot, "tools", tool.id)), adoptableTarget: join(hostHome, "local-tools", "tools", tool.id), id: `${host.id}:tool-link:${tool.id}` });
    }
    for (const command of selectedCommands(context)) {
      const commandSource = await selectedCommandSource(context, command);
      const content = await readText(commandSource);
      const path = host.commandMode === "markdown" ? join(hostHome, host.commandDirectory, `${command.id}.md`) : join(hostHome, host.skillDirectory, command.id, "SKILL.md");
      if (host.commandMode !== "markdown") {
        const sourceLink = context.hostContract?.variants.commands?.[command.id] ? null : await canonicalSourceLink(dirname(path), dirname(commandSource), `${host.id}:command-link:${command.id}`, context);
        if (sourceLink) {
          const existingLink = operations.find((operation) => operation.path === sourceLink.path);
          if (existingLink && existingLink.canonicalSource !== sourceLink.canonicalSource) throw new Error(`conflicting command/skill destination: ${command.id}`);
          if (!existingLink) operations.push(sourceLink);
          continue;
        }
      }
      const existing = operations.find((operation) => operation.path === path);
      if (existing) {
        if (existing.kind !== "file" || existing.content !== content) throw new Error(`conflicting command/skill destination: ${command.id}`);
        continue;
      }
      operations.push({ kind: "file", path, content, id: `${host.id}:command:${command.id}` });
    }
    if (host.id === "codex" && tools.length && context.hostContract?.rules?.mode !== "host-owned") operations.push({ kind: "file", path: join(hostHome, "rules", "agent-os.rules"), content: renderAllowRules(tools), id: "codex:allow-rules" });
  }

  const classified = [];
  for (const operation of operations) classified.push(await classifyOperation(operation, context.previousState, Boolean(context.options["adopt-existing"])));
  if ((context.hostContract || context.options._[0] === "release") && preserveUnselected) {
    const selectedPaths = new Set(operations.map((operation) => operation.path));
    for (const previous of context.previousState?.managed ?? []) {
      if (selectedPaths.has(previous.path)) continue;
      let matches = false;
      if (!await symlinkAncestor(previous.path)) {
        try {
          const info = await lstat(previous.path);
          if (previous.kind === "symlink" && info.isSymbolicLink()) matches = await readlink(previous.path) === previous.linkTarget;
          else if (info.isFile() && !info.isSymbolicLink()) {
            const current = await readText(previous.path);
            matches = previous.kind === "file" ? hash(current) === previous.hash : previous.kind === "managed-block" && hash(extractBlock(current)?.text ?? "") === previous.blockHash;
          }
        } catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      classified.push({ ...previous, retained: true, status: matches ? "unchanged" : "retained-drift", reason: matches ? null : "unselected managed target drifted; retained unchanged without adoption" });
    }
  }
  return classified;
}

function displayPath(context, target) {
  const rel = relative(context.userHome, target);
  return rel.startsWith("..") ? target : `~/${rel}`;
}

function planSummary(context, plan) {
  return {
    profile: context.profile.id,
    ...hostContractState(context),
    packs: context.packs.map((item) => item.id),
    hosts: context.hosts.map((item) => item.id),
    safe: Boolean(context.options.safe),
    apply: Boolean(context.options.apply),
    operations: plan.map((item) => ({ id: item.id, path: displayPath(context, item.path), status: item.status, reason: item.reason ?? null })),
    conflicts: plan.filter((item) => item.status === "conflict").length,
    ...((context.hostContract || context.options._[0] === "release") ? { retainedDrift: plan.filter((item) => item.status === "retained-drift").map((item) => ({ id: item.id, path: displayPath(context, item.path), reason: item.reason })) } : {}),
    externalTools: selectedTools(context).map((tool) => ({ id: tool.id, binary: tool.binary, auth: tool.auth })),
    platformExcludedTools: platformExcludedTools(context).map((tool) => ({ id: tool.id, platforms: tool.platforms })),
  };
}

async function atomicWrite(target, content) {
  if (await symlinkAncestor(target)) throw new Error("refusing write through symlink ancestor");
  try {
    if ((await lstat(target)).isSymbolicLink()) throw new Error("refusing write to a symlink");
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  await mkdir(dirname(target), { recursive: true });
  const temp = join(dirname(target), `.${Date.now()}-${process.pid}.agent-os.tmp`);
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, target);
}

function backupTarget(stateDir, target, timestamp) {
  const safe = resolve(target).replace(/^[/\\]+/, "").replaceAll("..", "__").replaceAll(":", "_");
  return join(stateDir, "backups", timestamp, safe);
}

async function applyPlan(context, plan, timestamp = new Date().toISOString().replaceAll(":", "-"), prepareOnly = false) {
  const conflicts = plan.filter((item) => item.status === "conflict");
  if (conflicts.length) throw new Error(`refusing apply with ${conflicts.length} conflict(s)`);
  if (context.hostContract && await hostContractFingerprint(context) !== context.hostContractDigest) throw new Error("host contract sources changed during planning; no targets written");
  const managed = [];

  // Stage every required backup before changing any managed destination. This
  // keeps a failed setup from leaving an untracked partial installation.
  for (const operation of plan) {
    if (!prepareOnly && operation.current != null) {
      const backup = backupTarget(context.stateDir, operation.path, timestamp);
      await atomicWrite(backup, operation.current);
    }
  }

  for (const operation of plan) {
    if (operation.status === "handoff") continue;
    if (operation.status === "adopt-matching-instructions") {
      // This file already contains the approved release. Preserve its bytes and
      // metadata, but do not carry forward the stale hash of the old release.
      if (prepareOnly || !await matchesInstructionRender(operation)) {
        throw new Error("instruction adoption changed before apply");
      }
      managed.push({ id: operation.id, kind: "file", path: operation.path, hash: hash(operation.content) });
      continue;
    }
    if (operation.retained) {
      managed.push(managedRecord(context.previousState, operation.path));
      continue;
    }
    if (operation.status === "unchanged" || operation.status === "adopt") {
      const previous = managedRecord(context.previousState, operation.path);
      if (previous) managed.push(previous);
      else if (operation.kind === "managed-block") managed.push({ id: operation.id, kind: operation.kind, path: operation.path, blockHash: hash(operation.block) });
      else if (operation.kind === "symlink") managed.push({ id: operation.id, kind: operation.kind, path: operation.path, linkTarget: operation.linkTarget });
      else managed.push({ id: operation.id, kind: operation.kind, path: operation.path, hash: hash(operation.content) });
      continue;
    }
    if (!prepareOnly) {
      if (operation.kind === "symlink") {
        await mkdir(dirname(operation.path), { recursive: true });
        if (operation.currentTarget !== null) await replaceSymlink(operation.path, operation.linkTarget);
        else await symlink(operation.linkTarget, operation.path);
      } else {
        await atomicWrite(operation.path, operation.next);
      }
    }
    if (operation.kind === "managed-block") managed.push({ id: operation.id, kind: operation.kind, path: operation.path, blockHash: hash(operation.block) });
    else if (operation.kind === "symlink") managed.push({ id: operation.id, kind: operation.kind, path: operation.path, linkTarget: operation.linkTarget });
    else managed.push({ id: operation.id, kind: operation.kind, path: operation.path, hash: hash(operation.content) });
  }

  const manifestDigest = hash(JSON.stringify(context.bundle));
  const state = {
    schema: 1,
    agentOsVersion: context.bundle.package.version,
    manifestDigest,
    profile: context.profile.id,
    packs: context.packs.map((item) => item.id),
    hosts: context.hosts.map((item) => item.id),
    installedAt: context.previousState?.installedAt ?? new Date().toISOString(),
    ...hostContractState(context),
    updatedAt: new Date().toISOString(),
    managed,
  };
  if (prepareOnly) return state;
  const config = {
    ...(context.hostContract ? context.config : {}),
    profile: context.profile.id,
    packs: state.packs,
    hosts: state.hosts,
    identity: context.config.identity ?? { displayName: "", addressAs: "", occasionalPraise: "" },
    paths: context.config.paths ?? { obsidianVault: "" },
    vaultAdapter: context.config.vaultAdapter ?? "",
  };
  // An explicit host contract owns declarations, not private configuration.
  if (!context.hostContract) await atomicWrite(join(context.stateDir, "config.json"), `${JSON.stringify(config, null, 2)}\n`);
  await atomicWrite(context.statePath, `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

// Pin the code as well as its manifest. A branch checkout can change while a
// human is reading a preview, and ignored package files can affect the render.
function releaseSource(revision) {
  if (typeof revision !== "string" || !/^[0-9a-f]{40}$/.test(revision)) throw new Error("release requires --revision with a full Git commit SHA");
  const git = (...args) => spawnSync("git", ["-C", REPO_ROOT, "-c", "core.fsmonitor=false", ...args], { encoding: "utf8", timeout: 15000 });
  const head = git("rev-parse", "HEAD");
  const branch = git("symbolic-ref", "-q", "HEAD");
  const status = git("status", "--porcelain", "--untracked-files=all", "--ignored=matching");
  if (head.status !== 0 || head.stdout.trim() !== revision || branch.status !== 1
    || status.status !== 0 || status.stdout) throw new Error("release source must be a clean detached checkout at the requested revision");
}

async function matchesInstructionRender(item) {
  return item.kind === "file" && item.id === "codex:instructions"
    && !await symlinkAncestor(item.path) && (await lstat(item.path)).isFile()
    && (await readFile(item.path)).equals(Buffer.from(item.content, "utf8"));
}

async function release(context) {
  const { options } = context;
  const revision = options.revision;
  const verificationUrl = options["verification-url"] ?? null;
  if (verificationUrl !== null && (typeof verificationUrl !== "string"
    || !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\/[0-9]+$/.test(verificationUrl))) {
    throw new Error("--verification-url must be an exact GitHub Actions run URL");
  }
  releaseSource(revision);
  const plan = await buildPlan(context);
  if (options["adopt-matching-instructions"]) {
    const selector = "manifest/host-contracts/windows-suite.json";
    const item = plan.find(entry => entry.id === "codex:instructions");
    const prior = item && managedRecord(context.previousState, item.path);
    if (platform() !== "win32" || options["host-contract"] !== selector ||
        context.hostContractPath !== selector || context.previousState?.hostContract?.path !== selector ||
        !item || item.status !== "conflict" || item.reason !== "managed file drifted" ||
        prior?.id !== item.id || prior.kind !== "file" || !/^[0-9a-f]{64}$/.test(prior.hash) ||
        item.current !== item.content || !await matchesInstructionRender(item)) {
      throw new Error("instruction adoption requires an exact candidate match for the owned Windows instruction file");
    }
    item.status = "adopt-matching-instructions";
    item.reason = "record the exact candidate instruction hash without rewriting the live file";
    item.next = item.current;
  }
  if (options.supervised) {
    for (const item of plan) {
      if (item.kind === "symlink" && item.status === "create" && item.currentTarget != null) item.status = "update";
    }
  }
  const handoffs = splitList(options["handoff-unselected"]) ?? [];
  if (new Set(handoffs).size !== handoffs.length) throw new Error("duplicate unselected handoff IDs");
  for (const id of handoffs) {
    const matches = plan.filter(item => item.id === id && item.retained);
    if (matches.length !== 1) throw new Error(`handoff must name one unselected ledger record: ${id}`);
    matches[0].status = "handoff";
    matches[0].reason = "leave the file untouched and move its prior ownership record to release history";
  }
  for (const operation of plan) {
    const previous = managedRecord(context.previousState, operation.path);
    if (options["accept-instruction-drift"] && previous?.kind === "managed-block"
      && operation.reason === "managed block drifted") {
      operation.status = "reviewed-instruction-replacement";
      operation.reason = "replace the reviewed managed block and preserve its surroundings";
      operation.next = mergeBlock(operation.current, operation.block);
    }
    if (options["consolidate-context-overlay"] && operation.id === "codex:instructions"
      && operation.kind === "managed-block" && operation.next !== undefined) {
      const start = "<!-- agent-os-context:start -->";
      const end = "<!-- agent-os-context:end -->";
      const from = operation.next.indexOf(start);
      const to = operation.next.indexOf(end);
      if ((from < 0) !== (to < 0) || (from >= 0 && (to < from
        || operation.next.indexOf(start, from + start.length) >= 0
        || operation.next.indexOf(end, to + end.length) >= 0))) {
        throw new Error("legacy context overlay has ambiguous markers; review its exact location");
      }
      if (from >= 0) {
        if (extractBlock(operation.next).end > from) throw new Error("legacy context overlay overlaps the managed instructions");
        operation.next = operation.next.slice(0, from) + operation.next.slice(to + end.length);
        operation.status = "reviewed-context-consolidation";
        operation.reason = "preserve surrounding instructions and replace the separate context overlay with the shared policy";
      }
    }
  }
  // Switch the executable last. The other targets are checked again after
  // writes, before the verified revision is written to the ledger.
  plan.sort((left, right) => Number(left.id === "agent-os:launcher") - Number(right.id === "agent-os:launcher"));
  const targets = plan.map((item) => ({
    id: item.id, path: item.path, status: item.status, reason: item.reason ?? null,
    previousLink: item.currentTarget ?? null, nextLink: item.linkTarget ?? null,
    before: item.current == null ? null : hash(item.current),
    after: item.next == null ? null : hash(item.next),
  }));
  if (options.supervised) {
    for (const [index, item] of plan.entries()) {
      if (item.status === "update" && item.kind !== "symlink") {
        item.mode = (await lstat(item.path)).mode & 0o777;
        targets[index].mode = item.mode;
      }
    }
  }
  const planDigest = hash(JSON.stringify({
    revision, verificationUrl, targets, selection: hostContractState(context), ledger: context.previousState, config: context.config,
  }));
  const summary = { ...planSummary(context, plan), revision, planDigest, verificationUrl };
  if (!options.apply) {
    console.log(JSON.stringify(summary, null, options.json ? 0 : 2));
    return;
  }
  if (options["plan-digest"] !== planDigest) throw new Error("release requires the exact current --plan-digest from a reviewed preview");
  if (summary.conflicts || summary.retainedDrift?.length) throw new Error("release blocked by live target conflicts; resolve each reported drift and preview again");
  releaseSource(revision);
  const id = options.supervised ? options["transaction-id"] : `${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}`;
  const receiptPath = join(context.stateDir, "releases", `${id}.json`);
  const receipt = {
    schema: 1, revision, planDigest, verificationUrl, previousRelease: context.previousState?.release ?? null,
    status: "started", backupId: id, startedAt: new Date().toISOString(), targets,
    handedOff: plan.filter(item => item.status === "handoff").map(item => managedRecord(context.previousState, item.path)),
  };
  const verify = async state => {
    for (const item of plan) {
      if (item.status === "adopt-matching-instructions" && !await matchesInstructionRender(item)) {
        throw new Error("instruction adoption changed during release");
      }
    }
    const readbackContext = { ...context, previousState: state };
    const readback = await buildPlan(readbackContext);
    const mismatches = readback.filter(({ status }) => status !== "unchanged");
    if (mismatches.length) throw new Error(`release readback mismatches: ${mismatches.map(({ id }) => id).join(", ")}`);
    releaseSource(revision);
  };
  if (options.supervised) {
    const state = await applyPlan(context, plan, id, true);
    await applyTransaction({ ...context, symlinkAncestor }, plan, state, receipt, () => verify(state));
    console.log(JSON.stringify({ ...summary, verified: true, receipt: "releases/" + id + ".json" }, null, options.json ? 0 : 2));
    return;
  }
  // Keep the input ledger and config with the file backups for recovery.
  for (const [name, value] of [["state", context.previousState], ["config", await readText(join(context.stateDir, "config.json"), null)]]) {
    if (value !== null) await atomicWrite(join(context.stateDir, "backups", id, `release-${name}.json`),
      typeof value === "string" ? value : JSON.stringify(value, null, 2));
  }
  await atomicWrite(receiptPath, JSON.stringify(receipt, null, 2));
  try {
    const state = await applyPlan(context, plan, id);
    await verify(state);
    receipt.status = "verified";
    receipt.promotedAt = new Date().toISOString();
    state.release = { revision, planDigest, promotedAt: receipt.promotedAt, receipt: `${id}.json` };
    await atomicWrite(context.statePath, JSON.stringify(state, null, 2));
    await atomicWrite(receiptPath, JSON.stringify(receipt, null, 2));
  } catch (error) {
    receipt.status = "failed";
    await atomicWrite(receiptPath, JSON.stringify(receipt, null, 2));
    throw new Error(`release failed; inspect recovery receipt releases/${id}.json: ${error.message}`);
  }
  console.log(JSON.stringify({ ...summary, verified: true, receipt: `releases/${id}.json` }, null, options.json ? 0 : 2));
}

// This deliberately evaluates only the instruction block and state record. It
// is for a provenance-only mismatch: the live block must already be exactly
// what the current portable profile renders, so no host guidance is written.
async function instructionReconciliationPlan(context) {
  if (context.hostContract) return ownershipReconciliationPlan(context);
  if (!context.previousState) {
    return [{ id: "instructions:ledger", path: context.statePath, status: "conflict", reason: "managed-state ledger is missing" }];
  }
  const views = await guidedViews(context);
  if (views) {
    // Never turn an instruction-only reconciliation into adoption of other assets.
    const topics = (await buildPlan(context, false)).filter(item => item.id.includes(":topic:"));
    const conflicts = topics.filter(item => item.status !== "unchanged");
    if (conflicts.length) return conflicts.map(item => ({
      ...item, status: "conflict", reason: "guided topic missing, modified or unowned",
    }));
  }
  const block = await renderInstructionBlock(context, views);
  const operations = [];
  for (const host of context.hosts) {
    const hostHome = host.id === "codex" ? context.codexHome : context.claudeHome;
    const path = join(hostHome, host.instructionFile);
    const previous = managedRecord(context.previousState, path);
    const integrity = await managedPathInfo(path, "managed-block");
    if (integrity.status !== "ok") {
      operations.push({ id: `${host.id}:instructions`, kind: "managed-block", path, status: "conflict", reason: integrity.reason ?? "managed instruction block is missing" });
      continue;
    }
    const current = await readText(path, null);
    let existing;
    try { existing = current === null ? null : extractBlock(current); }
    catch (error) {
      operations.push({ id: `${host.id}:instructions`, kind: "managed-block", path, status: "conflict", reason: error.message });
      continue;
    }
    if (!previous || previous.kind !== "managed-block") {
      operations.push({ id: `${host.id}:instructions`, kind: "managed-block", path, status: "conflict", reason: "instruction block is not ledger-owned" });
    } else if (!existing) {
      operations.push({ id: `${host.id}:instructions`, kind: "managed-block", path, status: "conflict", reason: "managed instruction block is missing" });
    } else if (existing.text !== block) {
      operations.push({ id: `${host.id}:instructions`, kind: "managed-block", path, status: "conflict", reason: "managed instruction block differs from the current portable render" });
    } else {
      operations.push({ id: `${host.id}:instructions`, kind: "managed-block", path, block, status: previous.blockHash === hash(existing.text) ? "unchanged" : "adopt" });
    }
  }
  return operations;
}

async function applyInstructionReconciliation(context, plan) {
  if (context.hostContract) return applyOwnershipReconciliation(context, plan);
  const conflicts = plan.filter((item) => item.status === "conflict");
  if (conflicts.length) throw new Error(`refusing instruction reconciliation with ${conflicts.length} conflict(s)`);
  if (!plan.some((item) => item.status === "adopt")) return context.previousState;

  const checked = await instructionReconciliationPlan(context);
  if (JSON.stringify(checked) !== JSON.stringify(plan)) throw new Error("instruction reconciliation targets changed; preview again");

  const blockHashes = new Map(plan.map((item) => [item.path, hash(item.block)]));
  const state = {
    ...context.previousState,
    agentOsVersion: context.bundle.package.version,
    manifestDigest: hash(JSON.stringify(context.bundle)),
    updatedAt: new Date().toISOString(),
    managed: context.previousState.managed.map((item) => blockHashes.has(item.path)
      ? { ...item, blockHash: blockHashes.get(item.path) }
      : item),
  };
  await atomicWrite(context.statePath, `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

// Ownership repair changes provenance only. It is deliberately separate from
// deployment: every existing target must already equal the portable plan.
async function ownershipReconciliationPlan(context) {
  if (!context.previousState || !Array.isArray(context.previousState.managed)) {
    return [{ id: "ownership:ledger", path: context.statePath, status: "conflict", reason: "managed-state ledger is missing or invalid" }];
  }
  for (const item of context.previousState.managed) {
    if (typeof item.path !== "string" || !isAbsolute(item.path) || !["file", "symlink", "managed-block"].includes(item.kind)) {
      return [{ id: "ownership:ledger", path: context.statePath, status: "conflict", reason: "invalid managed-state record" }];
    }
    if (ensureUnder(context.userHome, item.path, "managed-state target") !== item.path) {
      return [{ id: "ownership:ledger", path: context.statePath, status: "conflict", reason: "managed-state paths must be normalized" }];
    }
  }
  const ledgerInfo = await lstat(context.statePath);
  if (!ledgerInfo.isFile() || ledgerInfo.isSymbolicLink() || await symlinkAncestor(context.statePath)) {
    return [{ id: "ownership:ledger", path: context.statePath, status: "conflict", reason: "ownership ledger must be a regular file without symlink ancestors" }];
  }
  if (await symlinkAncestor(join(context.stateDir, "backups", "probe"))) {
    return [{ id: "ownership:ledger", path: context.statePath, status: "conflict", reason: "ownership backup storage must not traverse symlinks" }];
  }
  const priorPaths = context.previousState.managed.map((item) => item.path);
  if (new Set(priorPaths).size !== priorPaths.length) {
    return [{ id: "ownership:ledger", path: context.statePath, status: "conflict", reason: "duplicate managed-state paths" }];
  }
  const desired = await buildPlan(context, false);
  const operations = [];
  for (const item of desired) {
    const previous = managedRecord(context.previousState, item.path);
    const ancestor = await symlinkAncestor(item.path);
    if (ancestor) {
      operations.push({ ...item, status: "conflict", reason: "ownership reconciliation refuses a symlink ancestor" });
      continue;
    }
    let info;
    try { info = await lstat(item.path); } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    let record;
    let reason = null;
    if (item.kind === "symlink") {
      if (!info?.isSymbolicLink()) reason = "expected discovery symlink is missing or replaced";
      else if (await readlink(item.path) !== item.linkTarget) reason = "discovery symlink differs from the declared target";
      else {
        try {
          await realpath(item.path);
          record = { id: item.id, kind: item.kind, path: item.path, linkTarget: item.linkTarget };
        } catch (error) {
          if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) throw error;
          reason = "discovery symlink target is missing or invalid";
        }
      }
    } else if (!info?.isFile() || info.isSymbolicLink()) {
      reason = "expected regular file is missing or replaced";
    } else if (item.kind === "managed-block") {
      const current = await readText(item.path);
      let block;
      try { block = extractBlock(current); }
      catch (error) {
        operations.push({ ...item, status: "conflict", reason: error.message });
        continue;
      }
      if (!previous || previous.kind !== "managed-block") reason = "instruction block is not ledger-owned";
      else if (!block || block.text !== item.block) reason = "instruction block differs from the current portable render";
      else record = { id: item.id, kind: item.kind, path: item.path, blockHash: hash(item.block) };
    } else if (await readText(item.path) !== item.content) {
      reason = "file differs from the current portable render; preserve customization";
    } else {
      record = { id: item.id, kind: item.kind, path: item.path, hash: hash(item.content) };
    }
    if (record && previous?.kind === record.kind) record = { ...previous, ...record };
    operations.push({ ...item, record, status: reason ? "conflict" : previous && JSON.stringify(previous) === JSON.stringify(record) ? "unchanged" : "adopt", reason });
  }
  const paths = new Set(desired.map((item) => item.path));
  const sourceLinks = desired.filter((item) => item.canonicalSource);
  for (const item of context.previousState.managed) {
    if (paths.has(item.path)) continue;
    // Descendant file records are superseded by ownership of the source link.
    if (sourceLinks.some((link) => item.path.startsWith(link.path + sep))) {
      operations.push({ ...item, status: "retire", reason: "source discovery link owns no descendant files" });
      continue;
    }
    let info;
    try { info = await lstat(item.path); } catch (error) { if (error.code !== "ENOENT") throw error; }
    if (!info) {
      operations.push({ ...item, ...(context.hostContract ? { record: item, status: "retained-drift", reason: "unselected managed target is absent; retain prior ownership without adoption" } : { status: "retire", reason: "obsolete managed target is absent" }) });
      continue;
    }
    const ancestor = await symlinkAncestor(item.path);
    let matches = false;
    if (!ancestor && item.kind === "symlink" && info.isSymbolicLink()) matches = await readlink(item.path) === item.linkTarget;
    else if (!ancestor && info.isFile() && !info.isSymbolicLink()) {
      const current = await readText(item.path);
      try {
        matches = item.kind === "file" ? hash(current) === item.hash
          : item.kind === "managed-block" && hash(extractBlock(current)?.text ?? "") === item.blockHash;
      } catch { matches = false; }
    }
    operations.push({ ...item, record: item, status: matches ? "unchanged" : context.hostContract ? "retained-drift" : "conflict", reason: matches ? null : "unselected managed target drifted; preserve it" });
  }
  return operations;
}

async function applyOwnershipReconciliation(context, plan) {
  if (plan.some((item) => item.status === "conflict")) throw new Error("refusing ownership reconciliation with conflicts");
  if (context.hostContract && await hostContractFingerprint(context) !== context.hostContractDigest) throw new Error("host contract sources changed during reconciliation; no targets written");
  if (!plan.some((item) => ["adopt", "retire"].includes(item.status)) && JSON.stringify(context.previousState.hostContract ?? null) === JSON.stringify(hostContractState(context).hostContract ?? null)) return context.previousState;
  // Recheck the complete target plan and ledger immediately before mutation.
  const ledgerBefore = await readFile(context.statePath);
  const currentState = JSON.parse(ledgerBefore.toString("utf8"));
  if (JSON.stringify(currentState) !== JSON.stringify(context.previousState)) throw new Error("ownership ledger changed during reconciliation");
  const fresh = await ownershipReconciliationPlan(context);
  if (JSON.stringify(fresh) !== JSON.stringify(plan)) throw new Error("ownership targets changed during reconciliation");
  const state = {
    ...context.previousState,
    ...hostContractState(context),
    agentOsVersion: context.bundle.package.version,
    manifestDigest: hash(JSON.stringify(context.bundle)),
    updatedAt: new Date().toISOString(),
    managed: plan.filter((item) => item.status !== "retire").map((item) => item.record),
  };
  const timestamp = new Date().toISOString().replaceAll(":", "-");
  if (!(await readFile(context.statePath)).equals(ledgerBefore)) throw new Error("ownership ledger changed during reconciliation");
  await atomicWrite(backupTarget(context.stateDir, context.statePath, timestamp), ledgerBefore);
  await atomicWrite(context.statePath, `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

async function binaryAvailable(binary) {
  const pathEntries = (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean);
  for (const entry of pathEntries) {
    const names = process.platform === "win32" ? [binary, ...((process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").map((extension) => `${binary}${extension.toLowerCase()}`))] : [binary];
    for (const name of names) {
      const candidate = join(entry, name);
      try {
        const info = await stat(candidate);
        if (info.isFile() && (process.platform === "win32" || (info.mode & 0o111) !== 0)) return candidate;
      } catch {
        // Continue without reading tool-owned state.
      }
    }
  }
  return null;
}

function normalizeVaultAdapter(context) {
  const raw = context.config.vaultAdapter;
  if (raw == null || raw === "") return { status: "unbound", reason: null };
  if (typeof raw === "string") return { status: "invalid", reason: "legacy-string-unsupported" };
  if (typeof raw !== "object" || raw.version !== 1 || raw.kind !== "agent-secrets") {
    return { status: "invalid", reason: "unsupported-config" };
  }
  if (typeof raw.root !== "string" || !raw.root.trim()) return { status: "invalid", reason: "missing-root" };
  const helper = typeof raw.helper === "string" && raw.helper.trim() ? raw.helper.trim() : "scripts/agent-secrets";
  if (isAbsolute(helper)) return { status: "invalid", reason: "helper-must-be-relative" };
  let root;
  try {
    root = ensureUnder(context.userHome, raw.root, "vault adapter root");
  } catch {
    return { status: "invalid", reason: "root-outside-home" };
  }
  const helperPath = resolve(root, helper);
  const helperRelative = relative(root, helperPath);
  if (helperRelative === "" || helperRelative === ".." || helperRelative.startsWith(`..${sep}`)) {
    return { status: "invalid", reason: "helper-outside-root" };
  }
  const recordIds = {};
  if (raw.recordIds != null) {
    if (typeof raw.recordIds !== "object" || Array.isArray(raw.recordIds)) return { status: "invalid", reason: "invalid-record-ids" };
    for (const [tool, recordId] of Object.entries(raw.recordIds)) {
      if (!/^[a-z0-9][a-z0-9._-]*$/i.test(tool) || typeof recordId !== "string" || !/^[a-z0-9][a-z0-9._-]*$/i.test(recordId)) {
        return { status: "invalid", reason: "invalid-record-ids" };
      }
      recordIds[tool] = recordId;
    }
  }
  return { status: "configured", reason: null, root, helperPath, recordIds };
}

function safeVaultRecordPath(line) {
  const normalized = line.trim().replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("/") || normalized.includes("../")) return null;
  return /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.sops\.(?:yaml|yml|json|env)$/.test(normalized)
    ? normalized
    : null;
}

async function inspectVaultAdapter(context, override = null) {
  const normalized = override ?? normalizeVaultAdapter(context);
  if (normalized.status !== "configured") return { ...normalized, records: new Set() };
  try {
    const [resolvedHome, resolvedRoot, resolvedHelper] = await Promise.all([realpath(context.userHome), realpath(normalized.root), realpath(normalized.helperPath)]);
    const rootFromHome = relative(resolvedHome, resolvedRoot);
    const helperFromRoot = relative(resolvedRoot, resolvedHelper);
    if (rootFromHome === ".." || rootFromHome.startsWith(`..${sep}`)) return { ...normalized, status: "unavailable", reason: "root-resolves-outside-home", records: new Set() };
    if (helperFromRoot === ".." || helperFromRoot.startsWith(`..${sep}`)) return { ...normalized, status: "unavailable", reason: "helper-resolves-outside-root", records: new Set() };
    const info = await stat(normalized.helperPath);
    if (!info.isFile() || (process.platform !== "win32" && (info.mode & 0o111) === 0)) {
      return { ...normalized, status: "unavailable", reason: "helper-not-executable", records: new Set() };
    }
  } catch {
    return { ...normalized, status: "unavailable", reason: "helper-unavailable", records: new Set() };
  }
  const result = spawnSync(normalized.helperPath, ["list"], {
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 1024 * 1024,
    env: Object.fromEntries([
      ["AGENT_SECRETS_DIR", normalized.root],
      ...["HOME", "PATH", "SOPS_AGE_KEY_FILE", "LANG", "LC_ALL"].flatMap((name) => typeof process.env[name] === "string" ? [[name, process.env[name]]] : []),
    ]),
  });
  if (result.error || result.status !== 0) {
    return { ...normalized, status: "unavailable", reason: result.error?.code === "ETIMEDOUT" ? "helper-timeout" : "helper-failed", records: new Set() };
  }
  const records = new Set((result.stdout ?? "").split(/\r?\n/).map(safeVaultRecordPath).filter(Boolean));
  return { ...normalized, status: "available", reason: null, records };
}

async function managedVaultMetadata(context) {
  const records = new Set();
  try {
    for (const name of await readdir(join(context.vaultDir, "tools"))) {
      const safe = safeVaultRecordPath(`tools/${name}`);
      if (safe) records.add(safe);
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  let tmpClean = true;
  try { tmpClean = (await readdir(join(context.vaultDir, "tmp"))).length === 0; } catch (error) { if (error.code !== "ENOENT") throw error; }
  return {
    path: displayPath(context, context.vaultDir),
    config: await exists(join(context.vaultDir, ".sops.yaml")) ? "present-unverified" : "absent",
    records,
    tmpClean,
  };
}

function vaultArtifactState(records, recordId, role) {
  const extensions = role === "inventory" ? ["yaml", "yml", "json"] : ["env"];
  return extensions.some((extension) => records.has(`tools/${recordId}.sops.${extension}`)) ? "present-unverified" : "absent";
}

function toolReadiness(tool, available, vault, authMethods, permissionRequirements) {
  const actions = [];
  const hasVaultRoute = vault.declaration === "agent-vault";
  const hasAlternativeAuthRoute = hasVaultRoute && authMethods.length > 0;
  const vaultIsRequired = hasVaultRoute && !hasAlternativeAuthRoute;
  if (!available) actions.push(`Review and preview: agent-os install --tools ${tool.id}`);
  if (vault.status === "unconfigured" || vault.status === "incomplete") {
    actions.push(hasAlternativeAuthRoute
      ? `Choose one supported authentication route for ${tool.id}: run the human-login preflight or add the missing encrypted record`
      : vault.source === "adapter"
        ? `Add the missing encrypted ${tool.id} record through the configured vault adapter`
        : `Initialize or fill the managed vault record for ${tool.id}`);
  } else if (vault.status === "unknown") {
    actions.push(hasAlternativeAuthRoute
      ? `Use ${tool.id}'s human-login preflight, or repair the optional vault adapter route`
      : "Repair or rebind the configured vault adapter metadata check");
  } else if (vault.status === "records-present-unverified") {
    actions.push(hasAlternativeAuthRoute
      ? `Verify either ${tool.id}'s encrypted record or its human-login route when authenticated work is requested`
      : `Verify the encrypted ${tool.id} record only when authenticated work is requested`);
  }
  if (authMethods.length && !hasAlternativeAuthRoute) actions.push(`Run ${tool.id}'s supported authentication preflight; sign in manually only if needed`);
  if (permissionRequirements.length) actions.push(`Verify ${tool.id}'s required macOS permission; grant it manually only if absent`);
  if (!actions.length) actions.push("Ready for the documented preflight");

  const status = !available ? "unavailable"
    : vaultIsRequired && (vault.status === "unconfigured" || vault.status === "incomplete") ? "configuration-incomplete"
    : vaultIsRequired && vault.status === "unknown" ? "unknown"
    : authMethods.length || permissionRequirements.length || vault.status === "records-present-unverified" ? "preflight-required"
    : "ready-for-preflight";
  return { status, actions };
}

async function stateHealth(context) {
  const managed = [];
  const drift = [];
  if (context.hostContractDrift) drift.push({ path: context.hostContractPath, status: "drift", scope: "host-contract", reason: "host contract source or selection drifted" });
  for (const item of context.previousState?.managed ?? []) {
    let status = "drift";
    const validPath = typeof item.path === "string" && isAbsolute(item.path) && resolve(item.path) === item.path
      && (item.path === context.userHome || item.path.startsWith(context.userHome + sep));
    if (validPath && ["file", "managed-block", "symlink"].includes(item.kind)) {
      status = (await managedPathInfo(item.path, item.kind)).status;
      if (status === "ok") {
        try {
          if (item.kind === "symlink") {
            if (await readlink(item.path) !== item.linkTarget) status = "drift";
            else await realpath(item.path);
          } else {
            const current = await readText(item.path);
            if (item.kind === "managed-block") {
              const block = extractBlock(current);
              if (!block || hash(block.text) !== item.blockHash) status = "drift";
            } else if (hash(current) !== item.hash) status = "drift";
          }
        } catch (error) {
          if (error.code === "ENOENT") status = item.kind === "symlink" ? "broken-target" : "missing";
          else if (["ENOTDIR", "ELOOP", "EISDIR"].includes(error.code) || !error.code) status = "drift";
          else throw error;
        }
      }
    }
    const entry = { path: typeof item.path === "string" ? displayPath(context, item.path) : "invalid managed target", status };
    managed.push(entry);
    if (status !== "ok") drift.push(entry);
  }
  for (const host of context.hosts) {
    const hostHome = host.id === "codex" ? context.codexHome : context.claudeHome;
    const root = join(hostHome, host.skillDirectory);
    let entries = [];
    try {
      if (await symlinkAncestor(join(root, "probe"))) continue;
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) { if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) throw error; }
    for (const entry of entries.filter((item) => item.isSymbolicLink())) {
      const path = join(root, entry.name);
      const owned = managedRecord(context.previousState, path);
      // The ledger check above must win before discovery reads a replaced link.
      if (owned && (owned.kind !== "symlink" || managed.find(item => item.path === displayPath(context, path))?.status !== "ok")) continue;
      if (!owned && (context.previousState?.managed ?? []).some(item => typeof item.path === "string" && item.path.startsWith(path + sep))) continue;
      let status = "ok";
      try {
        await realpath(path);
        if (!(await stat(join(path, "SKILL.md"))).isFile()) status = "missing-entrypoint";
      } catch (error) {
        if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) status = "broken-target";
        else throw error;
      }
      if (status !== "ok") drift.push({ path: displayPath(context, path), status, scope: "host-skill" });
    }
  }
  return { installed: Boolean(context.previousState), managed, drift };
}

function cutoverStatePath(context) {
  return join(context.stateDir, "live-cutover-state.json");
}

function cutoverBackupPath(context) {
  return join(context.stateDir, "live-cutover", "AGENTS.md.original");
}

function cutoverPaths(context) {
  return {
    agents: join(context.codexHome, "AGENTS.md"),
    skills: join(context.codexHome, "skills"),
  };
}

function canonicalCommandTarget(id) {
  return join(REPO_ROOT, "commands", id);
}

function normalManagedLauncher(context) {
  const path = launcherPath(context);
  return context.previousState?.managed?.find((item) => item.kind === "symlink" && item.path === path) ?? null;
}

async function readCutoverState(context) {
  try {
    return await readJson(cutoverStatePath(context));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function inspectCutoverLink(path) {
  try {
    const info = await lstat(path);
    if (!info.isSymbolicLink()) return { kind: info.isDirectory() ? "directory" : "file", rawTarget: null, resolvedTarget: null };
    const rawTarget = await readlink(path);
    try {
      return { kind: "symlink", rawTarget, resolvedTarget: await realpath(path) };
    } catch (error) {
      if (error.code === "ENOENT") return { kind: "broken-symlink", rawTarget, resolvedTarget: null };
      throw error;
    }
  } catch (error) {
    if (error.code === "ENOENT") return { kind: "missing", rawTarget: null, resolvedTarget: null };
    throw error;
  }
}

function exactGuidancePlan(content) {
  if (content === null) return { status: "conflict", reason: "Codex AGENTS.md is missing", original: null, next: null };
  const legacyCount = content.split(LEGACY_GUIDANCE).length - 1;
  const targetCount = content.split(CUTOVER_GUIDANCE).length - 1;
  const previousTargetCount = content.split(PREVIOUS_CUTOVER_GUIDANCE).length - 1;
  if (legacyCount === 1 && targetCount === 0 && previousTargetCount === 0) return { status: "replace-guidance", reason: null, original: content, next: content.replace(LEGACY_GUIDANCE, CUTOVER_GUIDANCE) };
  if (legacyCount === 0 && targetCount + previousTargetCount === 1) return { status: "already-cut-over", reason: null, original: content, next: content };
  return { status: "conflict", reason: "Codex AGENTS.md does not contain exactly one recognized cutover guidance sentence", original: content, next: null };
}

async function inspectAppliedCutover(context, state) {
  const paths = cutoverPaths(context);
  const links = {};
  const drift = [];
  for (const id of LIVE_CUTOVER_COMMAND_IDS) {
    const current = await inspectCutoverLink(join(paths.skills, id));
    const expected = state?.links?.[id];
    const canonical = canonicalCommandTarget(id);
    const matches = current.kind === "symlink" && expected && current.rawTarget === expected.appliedTarget && current.resolvedTarget === canonical;
    links[id] = matches ? "managed" : current.kind;
    if (!matches) drift.push(`command:${id}`);
  }
  const launcher = await inspectCutoverLink(launcherPath(context));
  const expectedLauncher = state?.launcher;
  const launcherMatches = launcher.kind === "symlink" && expectedLauncher && launcher.rawTarget === expectedLauncher.appliedTarget && launcher.resolvedTarget === canonicalLauncherTarget();
  const setupLauncher = normalManagedLauncher(context);
  const launcherManagedBySetup = launcher.kind === "symlink" && setupLauncher && launcher.rawTarget === setupLauncher.linkTarget && launcher.resolvedTarget === canonicalLauncherTarget();
  if (!launcherMatches && !launcherManagedBySetup) drift.push("launcher");
  const guidance = await readText(paths.agents, null);
  // Cutover owns precisely one canonical sentence, not every later addition to
  // the owner's global guidance. Rollback remains full-hash guarded below so
  // it never overwrites post-cutover edits.
  const guidanceMatches = guidance !== null && exactGuidancePlan(guidance).status === "already-cut-over";
  if (!guidanceMatches) drift.push("guidance");
  return { links, launcher: launcherMatches ? (expectedLauncher.created ? "managed" : "preserved-managed") : launcherManagedBySetup ? "managed-by-setup" : launcher.kind, guidance: guidanceMatches ? "managed" : guidance === null ? "missing" : "drifted", drift };
}

async function liveCutoverPlan(context) {
  const state = await readCutoverState(context);
  const paths = cutoverPaths(context);
  if (state?.status === "applied") {
    const applied = await inspectAppliedCutover(context, state);
    return {
      action: "live-cutover",
      apply: Boolean(context.options.apply),
      mode: applied.drift.length ? "drift" : "already-applied",
      operations: LIVE_CUTOVER_COMMAND_IDS.map((id) => ({ path: displayPath(context, join(paths.skills, id)), status: applied.links[id], reason: null })).concat([{ path: displayPath(context, launcherPath(context)), status: applied.launcher, reason: null }, { path: displayPath(context, paths.agents), status: applied.guidance, reason: null }]),
      conflicts: applied.drift.map((item) => `managed ${item} drifted`),
      state,
      guidance: null,
    };
  }
  if (state && state.status !== "rolled-back") {
    return { action: "live-cutover", apply: Boolean(context.options.apply), mode: "unknown-state", operations: [], conflicts: ["existing live-cutover state is incomplete or unrecognized"], state, guidance: null };
  }

  const guidance = exactGuidancePlan(await readText(paths.agents, null));
  const operations = [];
  const conflicts = [];
  let legacyRoot = null;
  if (context.options["legacy-root"]) {
    try {
      legacyRoot = await realpath(resolve(context.options["legacy-root"]));
    } catch {
      conflicts.push("legacy root is not resolvable");
    }
  } else if (context.options.apply) {
    conflicts.push("live-cutover --apply requires --legacy-root for the first apply");
  }
  for (const id of LEGACY_COMMAND_IDS) {
    const path = join(paths.skills, id);
    const current = await inspectCutoverLink(path);
    const expectedLegacy = legacyRoot ? join(legacyRoot, "commands", id) : null;
    const adoptable = current.kind === "symlink" && expectedLegacy !== null && current.resolvedTarget === expectedLegacy;
    operations.push({ path: displayPath(context, path), status: adoptable ? "adopt-legacy-link" : current.kind, reason: adoptable ? null : "must be a symlink resolving exactly to the declared legacy command" , current });
    if (!adoptable) conflicts.push(`command:${id} is not an adoptable legacy symlink`);
  }
  const teachPath = join(paths.skills, "teach");
  const teach = await inspectCutoverLink(teachPath);
  operations.push({ path: displayPath(context, teachPath), status: teach.kind === "missing" ? "create-link" : teach.kind, reason: teach.kind === "missing" ? null : "teach must be absent before first cutover", current: teach });
  if (teach.kind !== "missing") conflicts.push("command:teach must be absent before first cutover");
  const launcher = await inspectCutoverLink(launcherPath(context));
  const normalLauncher = normalManagedLauncher(context);
  const launcherManagedByNormalLifecycle = launcher.kind === "symlink" && normalLauncher && launcher.rawTarget === normalLauncher.linkTarget && launcher.resolvedTarget === canonicalLauncherTarget();
  const launcherCreatable = launcher.kind === "missing";
  operations.push({ path: displayPath(context, launcherPath(context)), status: launcherCreatable ? "create-launcher" : launcherManagedByNormalLifecycle ? "preserve-managed-launcher" : launcher.kind, reason: launcherCreatable || launcherManagedByNormalLifecycle ? null : "launcher must be absent or managed by the Agent OS lifecycle", current: launcher });
  if (!launcherCreatable && !launcherManagedByNormalLifecycle) conflicts.push("launcher is not absent or known Agent OS-managed state");
  operations.push({ path: displayPath(context, paths.agents), status: guidance.status, reason: guidance.reason });
  if (guidance.status === "conflict") conflicts.push(`guidance: ${guidance.reason}`);
  if (!state && guidance.status === "already-cut-over") conflicts.push("guidance is already replaced but no live-cutover state exists");
  return { action: "live-cutover", apply: Boolean(context.options.apply), mode: "first-apply", operations, conflicts, state, guidance, legacyRoot };
}

async function replaceSymlink(path, target) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${Date.now()}-${process.pid}.agent-os-link`);
  await symlink(target, temporary);
  await rename(temporary, path);
}

async function applyLiveCutover(context, plan) {
  if (plan.mode === "already-applied") return;
  if (plan.conflicts.length) throw new Error(`refusing live cutover with ${plan.conflicts.length} conflict(s): ${plan.conflicts.join("; ")}`);
  if (!context.options["legacy-root"]) throw new Error("live-cutover --apply requires --legacy-root for the first apply");
  const paths = cutoverPaths(context);
  const links = {};
  for (const id of LEGACY_COMMAND_IDS) {
    const current = plan.operations.find((item) => item.path === displayPath(context, join(paths.skills, id))).current;
    links[id] = { originalTarget: current.rawTarget, originalResolvedTarget: current.resolvedTarget, appliedTarget: canonicalCommandTarget(id), appliedResolvedTarget: canonicalCommandTarget(id) };
  }
  links.teach = { originalTarget: null, originalResolvedTarget: null, appliedTarget: canonicalCommandTarget("teach"), appliedResolvedTarget: canonicalCommandTarget("teach") };
  const launcherOperation = plan.operations.find((item) => item.path === displayPath(context, launcherPath(context)));
  const launcher = launcherOperation.current;
  const pending = {
    version: 1,
    status: "pending",
    appliedAt: null,
    links,
    launcher: {
      originalTarget: launcher.rawTarget,
      originalResolvedTarget: launcher.resolvedTarget,
      appliedTarget: launcher.kind === "missing" ? canonicalLauncherTarget() : launcher.rawTarget,
      appliedResolvedTarget: canonicalLauncherTarget(),
      created: launcher.kind === "missing",
    },
    guidance: {
      backup: relative(context.stateDir, cutoverBackupPath(context)),
      originalHash: hash(plan.guidance.original),
      appliedHash: hash(plan.guidance.next),
    },
  };
  await atomicWrite(cutoverBackupPath(context), plan.guidance.original);
  await atomicWrite(cutoverStatePath(context), `${JSON.stringify(pending, null, 2)}\n`);
  for (const id of LIVE_CUTOVER_COMMAND_IDS) await replaceSymlink(join(paths.skills, id), canonicalCommandTarget(id));
  if (pending.launcher.created) await replaceSymlink(launcherPath(context), canonicalLauncherTarget());
  await atomicWrite(paths.agents, plan.guidance.next);
  const state = { ...pending, status: "applied", appliedAt: new Date().toISOString() };
  await atomicWrite(cutoverStatePath(context), `${JSON.stringify(state, null, 2)}\n`);
}

async function liveRollbackPlan(context) {
  const state = await readCutoverState(context);
  const paths = cutoverPaths(context);
  if (!state || state.status === "rolled-back") return { action: "live-rollback", apply: Boolean(context.options.apply), mode: "not-applied", operations: [], conflicts: [], state: state ?? null, guidance: null };
  if (state.status === "pending") return pendingRollbackPlan(context, state);
  if (state.status !== "applied") return { action: "live-rollback", apply: Boolean(context.options.apply), mode: "unknown-state", operations: [], conflicts: ["live-cutover state is incomplete or unrecognized"], state, guidance: null };
  const applied = await inspectAppliedCutover(context, state);
  const backup = await readText(cutoverBackupPath(context), null);
  const conflicts = [...applied.drift];
  if (backup === null || hash(backup) !== state.guidance.originalHash) conflicts.push("guidance-backup");
  const currentGuidance = await readText(cutoverPaths(context).agents, null);
  const guidanceUnchanged = currentGuidance !== null && hash(currentGuidance) === state.guidance.appliedHash;
  if (!guidanceUnchanged) conflicts.push("guidance:post-cutover-edit");
  const operations = LEGACY_COMMAND_IDS.map((id) => ({ path: displayPath(context, join(paths.skills, id)), status: applied.links[id] === "managed" ? "restore-link" : "conflict", reason: applied.links[id] === "managed" ? null : "managed command drifted" }));
  operations.push({ path: displayPath(context, join(paths.skills, "teach")), status: applied.links.teach === "managed" ? "remove-link" : "conflict", reason: applied.links.teach === "managed" ? null : "managed command drifted" });
  operations.push({ path: displayPath(context, launcherPath(context)), status: applied.launcher === "managed" || applied.launcher === "preserved-managed" ? state.launcher.created ? "remove-launcher" : "preserve-launcher" : "conflict", reason: applied.launcher === "managed" || applied.launcher === "preserved-managed" ? null : "managed launcher drifted" });
  operations.push({ path: displayPath(context, paths.agents), status: applied.guidance === "managed" && !conflicts.includes("guidance-backup") && guidanceUnchanged ? "restore-guidance" : "conflict", reason: applied.guidance !== "managed" ? "managed guidance anchor drifted" : !guidanceUnchanged ? "post-cutover guidance changed" : conflicts.includes("guidance-backup") ? "original guidance backup drifted" : null });
  return { action: "live-rollback", apply: Boolean(context.options.apply), mode: "applied", operations, conflicts, state, guidance: backup };
}

function matchesRecordedLink(current, record, canonical) {
  const original = record.originalTarget === null
    ? current.kind === "missing"
    : current.kind === "symlink" && current.rawTarget === record.originalTarget && current.resolvedTarget === record.originalResolvedTarget;
  const applied = current.kind === "symlink" && current.rawTarget === record.appliedTarget && current.resolvedTarget === canonical;
  return { original, applied };
}

async function pendingRollbackPlan(context, state) {
  const paths = cutoverPaths(context);
  const backup = await readText(cutoverBackupPath(context), null);
  const conflicts = [];
  if (!state.links || !state.launcher || !state.guidance || backup === null || hash(backup ?? "") !== state.guidance?.originalHash) conflicts.push("cutover-state-or-guidance-backup");
  const restore = { links: {}, launcher: null, guidance: null };
  const operations = [];
  for (const id of LIVE_CUTOVER_COMMAND_IDS) {
    const record = state.links?.[id];
    const current = await inspectCutoverLink(join(paths.skills, id));
    if (!record) {
      conflicts.push(`command:${id}:missing-state`);
      operations.push({ path: displayPath(context, join(paths.skills, id)), status: "conflict", reason: "missing recorded target" });
      continue;
    }
    const match = matchesRecordedLink(current, record, canonicalCommandTarget(id));
    if (!match.original && !match.applied) {
      conflicts.push(`command:${id}:unknown-drift`);
      operations.push({ path: displayPath(context, join(paths.skills, id)), status: "conflict", reason: "current target is neither recorded original nor canonical applied target" });
      continue;
    }
    restore.links[id] = match.applied;
    operations.push({ path: displayPath(context, join(paths.skills, id)), status: match.applied ? (id === "teach" ? "remove-link" : "restore-link") : "already-original", reason: null });
  }
  const launcherCurrent = await inspectCutoverLink(launcherPath(context));
  const launcherMatch = state.launcher ? matchesRecordedLink(launcherCurrent, state.launcher, canonicalLauncherTarget()) : { original: false, applied: false };
  if (!launcherMatch.original && !launcherMatch.applied) {
    conflicts.push("launcher:unknown-drift");
    operations.push({ path: displayPath(context, launcherPath(context)), status: "conflict", reason: "current target is neither recorded original nor canonical applied target" });
  } else {
    restore.launcher = launcherMatch.applied;
    operations.push({ path: displayPath(context, launcherPath(context)), status: launcherMatch.applied && state.launcher.created ? "remove-launcher" : launcherMatch.applied ? "restore-launcher" : "already-original", reason: null });
  }
  const guidance = await readText(paths.agents, null);
  const guidanceOriginal = guidance !== null && state.guidance && hash(guidance) === state.guidance.originalHash;
  const guidanceApplied = guidance !== null && state.guidance && hash(guidance) === state.guidance.appliedHash;
  if (!guidanceOriginal && !guidanceApplied) {
    conflicts.push("guidance:unknown-drift");
    operations.push({ path: displayPath(context, paths.agents), status: "conflict", reason: "guidance is neither recorded original nor recorded applied content" });
  } else {
    restore.guidance = guidanceApplied;
    operations.push({ path: displayPath(context, paths.agents), status: guidanceApplied ? "restore-guidance" : "already-original", reason: null });
  }
  return { action: "live-rollback", apply: Boolean(context.options.apply), mode: "pending", operations, conflicts, state, guidance: backup, restore };
}

async function applyLiveRollback(context, plan) {
  if (plan.mode === "not-applied") return;
  if (plan.conflicts.length) throw new Error(`refusing live rollback with ${plan.conflicts.length} conflict(s): ${plan.conflicts.join("; ")}`);
  const paths = cutoverPaths(context);
  if (plan.mode === "pending") {
    for (const id of LEGACY_COMMAND_IDS) if (plan.restore.links[id]) await replaceSymlink(join(paths.skills, id), plan.state.links[id].originalTarget);
    if (plan.restore.links.teach) await rm(join(paths.skills, "teach"), { force: true });
    if (plan.restore.launcher) {
      if (plan.state.launcher.originalTarget === null) await rm(launcherPath(context), { force: true });
      else await replaceSymlink(launcherPath(context), plan.state.launcher.originalTarget);
    }
    if (plan.restore.guidance) await atomicWrite(paths.agents, plan.guidance);
    const pendingState = { ...plan.state, status: "rolled-back", rolledBackAt: new Date().toISOString() };
    await atomicWrite(cutoverStatePath(context), `${JSON.stringify(pendingState, null, 2)}\n`);
    return;
  }
  for (const id of LEGACY_COMMAND_IDS) await replaceSymlink(join(paths.skills, id), plan.state.links[id].originalTarget);
  await rm(join(paths.skills, "teach"), { force: true });
  if (plan.state.launcher.created) await rm(launcherPath(context), { force: true });
  await atomicWrite(paths.agents, plan.guidance);
  const state = { ...plan.state, status: "rolled-back", rolledBackAt: new Date().toISOString() };
  await atomicWrite(cutoverStatePath(context), `${JSON.stringify(state, null, 2)}\n`);
}

async function liveCutoverStatus(context) {
  // Keep the original cutover receipt for history, but check the promoted
  // release ledger for current ownership after the installer takes over.
  if (context.previousState?.release) return { status: "superseded-by-release", commands: {}, guidance: "release-managed" };
  const state = await readCutoverState(context);
  if (!state) return { status: "not-applied", commands: {}, guidance: "not-managed" };
  if (state.status === "rolled-back") return { status: "rolled-back", commands: {}, guidance: "restored" };
  if (state.status !== "applied") return { status: "unknown-state", commands: {}, guidance: "unknown" };
  const applied = await inspectAppliedCutover(context, state);
  return { status: applied.drift.length ? "drift" : "applied", commands: applied.links, launcher: applied.launcher, guidance: applied.guidance, drift: applied.drift };
}

async function directoryNames(path) {
  try {
    return (await readdir(path, { withFileTypes: true })).map((entry) => entry.name).filter((name) => !name.startsWith(".")).sort();
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function statusReport(context, catalogue = false) {
  const health = await stateHealth(context);
  const liveCutover = await liveCutoverStatus(context);
  const tools = [];
  const requirements = context.bundle.secrets.requirements;
  const managedVault = await managedVaultMetadata(context);
  const adapter = await inspectVaultAdapter(context);
  for (const tool of selectedTools(context)) {
    const available = Boolean(await binaryAvailable(tool.binary));
    const toolRequirements = requirements.filter((item) => item.tool === tool.id && item.class === "agent-vault");
    const authMethods = tool.auth.filter((item) => ["human-login", "browser-session", "telecom-consent"].includes(item));
    const permissionRequirements = tool.auth.filter((item) => item === "macos-permission");
    const recordSource = adapter.status === "unbound" ? managedVault.records : adapter.records;
    const recordId = adapter.recordIds?.[tool.id] ?? tool.id;
    const source = toolRequirements.length ? (adapter.status === "unbound" ? "managed" : "adapter") : null;
    const inventory = !toolRequirements.length ? "not-applicable"
      : ["invalid", "unavailable"].includes(adapter.status) ? "unknown"
      : vaultArtifactState(recordSource, recordId, "inventory");
    const env = !toolRequirements.length ? "not-applicable"
      : ["invalid", "unavailable"].includes(adapter.status) ? "unknown"
      : vaultArtifactState(recordSource, recordId, "env");
    const vaultStatus = !toolRequirements.length ? "not-required"
      : ["invalid", "unavailable"].includes(adapter.status) ? "unknown"
      : inventory === "absent" && env === "absent" ? "unconfigured"
      : inventory === "absent" || env === "absent" ? "incomplete"
      : "records-present-unverified";
    const vault = {
      declaration: toolRequirements.length ? "agent-vault" : "not-required",
      source,
      inventory,
      env,
      status: vaultStatus,
      usability: toolRequirements.length ? "unknown" : "not-applicable",
    };
    const routes = [
      ...(toolRequirements.length ? [{ kind: "agent-vault", status: vault.status, evidence: "metadata-only" }] : []),
      ...authMethods.map((kind) => ({ kind, status: "unknown", evidence: "not-probed" })),
    ];
    const authentication = {
      methods: authMethods,
      mode: routes.length > 1 ? "any-of" : routes.length === 1 ? "single" : "not-required",
      routes,
      status: routes.length ? "unknown" : "not-required",
      evidence: routes.length ? "not-probed" : "not-applicable",
    };
    const permissions = { requirements: permissionRequirements, status: permissionRequirements.length ? "unknown" : "not-required", evidence: permissionRequirements.length ? "not-probed" : "not-applicable" };
    tools.push({
      id: tool.id,
      binary: tool.binary,
      cli: { status: available ? "present" : "absent", evidence: "filesystem-executable" },
      vault,
      authentication,
      permissions,
      disposition: tool.disposition,
      readiness: toolReadiness(tool, available, vault, authMethods, permissionRequirements),
    });
  }
  const registryPath = join(context.localToolsRoot, "registry.json");
  const readinessSummary = Object.fromEntries([...new Set(tools.map((tool) => tool.readiness.status))].sort().map((status) => [status, tools.filter((tool) => tool.readiness.status === status).length]));
  const report = {
    reportSchema: 2,
    ...hostContractState(context),
    installed: health.installed,
    profile: context.profile.id,
    packs: context.packs.map((item) => item.id),
    hosts: context.hosts.map((item) => item.id),
    drift: health.drift,
    registry: { path: displayPath(context, registryPath), status: await exists(registryPath) ? "present" : "absent" },
    vault: {
      managed: { path: managedVault.path, config: managedVault.config, tmpClean: managedVault.tmpClean, recordCount: managedVault.records.size },
      adapter: { status: adapter.status, reason: adapter.reason, recordCount: adapter.records.size },
    },
    liveCutover,
    tools,
    readinessSummary,
    platformExcludedTools: platformExcludedTools(context).map((tool) => ({ id: tool.id, platforms: tool.platforms })),
  };
  if (catalogue) {
    report.commands = context.bundle.commands.commands.map(({ id, disposition, selectedByDefault, purpose }) => ({ id, disposition, selectedByDefault, purpose }));
    report.workflows = context.bundle.packs.packs.map(({ id, description }) => ({ id, description }));
    report.skills = context.bundle.skills.skills;
    report.hostSkills = {
      codex: await directoryNames(join(context.codexHome, "skills")),
      "claude-code": await directoryNames(join(context.claudeHome, "skills")),
    };
    report.automationDefinitions = await automationCatalog([
      { source: "state", path: join(context.stateDir, "automations") },
      { source: "codex", path: join(context.codexHome, "automations") },
      { source: "claude-code", path: join(context.claudeHome, "automations") },
    ]);
    // Retain the legacy definition-ID list; presence never means a job ran.
    report.automations = [...new Set(report.automationDefinitions.map((item) => item.id).filter((id) => id !== null))].sort();
    report.plugins = [...new Set([...(await directoryNames(join(context.codexHome, "plugins"))), ...(await directoryNames(join(context.claudeHome, "plugins")))])].sort();
    const toolCommands = [];
    for (const tool of selectedTools(context)) {
      if (!tool.command || !(await exists(join(context.codexHome, "skills", tool.id, "SKILL.md")))) continue;
      const source = context.bundle.sources.sources.find((item) => item.id === tool.source);
      const variant = context.hostContract?.variants.tools?.[tool.id];
      let declaredPin = source?.pin ?? null;
      if (variant) {
        const text = await readText(variant.skillSource);
        const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
        const pin = frontmatter?.match(/^source_pin:\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^#\r\n]*?))\s*(?:#.*)?$/m);
        declaredPin = pin ? (pin[1] ?? pin[2] ?? pin[3]).trim() || null : null;
      }
      toolCommands.push({ group: "personal-slash-commands", id: tool.id,
        description: variant ? `${tool.command.purpose}${declaredPin ? ` Declared contract pin ${declaredPin}.` : " Selected contract variant; no source pin declared."}` : `${tool.command.purpose} Contract ${source.pin}.`,
        declaredSourcePin: declaredPin, contractSource: variant?.skillPath ?? "manifest/sources.json", installedBinaryVersion: "not-probed",
        source: "manifest/tools.json", invocation: tool.command.invocation,
        sourcePath: `<CODEX_HOME>/skills/${tool.id}/SKILL.md`, status: "installed" });
    }
    const skillCommands = [];
    for (const skill of context.bundle.skills.skills.filter((item) => item.path)) {
      if (!skill.command || !(await exists(join(context.codexHome, "skills", skill.id, "SKILL.md")))) continue;
      skillCommands.push({ group: "personal-slash-commands", id: skill.id,
        description: skill.command.purpose, source: "manifest/skills.json",
        invocation: skill.command.invocation,
        sourcePath: `<CODEX_HOME>/skills/${skill.id}/SKILL.md`, status: "installed" });
    }
    const commandEntries = await Promise.all(report.commands.map(async (item) => {
      const command = context.bundle.commands.commands.find((entry) => entry.id === item.id);
      return { group: "personal-slash-commands", id: item.id, description: item.purpose,
        source: "manifest/commands.json", invocation: command.invocation ?? `/${item.id}`,
        sourcePath: `<CODEX_HOME>/skills/${item.id}/SKILL.md`,
        status: await exists(join(context.codexHome, "skills", item.id, "SKILL.md")) ? "installed" : "absent" };
    }));
    report.classifiedCatalogue = [
      ...commandEntries,
      ...toolCommands,
      ...skillCommands,
      ...report.workflows.map((item) => ({ group: "workflows", id: item.id, description: item.description, source: "manifest/packs.json" })),
      ...report.automationDefinitions.map((item) => ({ ...item,
        group: item.status === "active" ? "active-automations" : item.status === "paused" ? "paused-automations" : "automation-definitions",
        description: "Scheduler definition only; execution and effective model/effort are unverified." })),
      ...tools.map((item) => ({ group: "local-tools", id: item.id, description: item.binary, source: "managed local-tools registry" })),
      ...report.plugins.map((id) => ({ group: "plugins", id, description: "directory entry", source: "host plugins directory" })),
      ...report.skills.map((item) => ({ group: "standalone-skills", id: item.id, description: item.description, source: "manifest/skills.json" })),
    ];
  }
  return report;
}

async function doctorReport(context) {
  const validation = await validateBundle(context.bundle);
  const status = await statusReport(context, false);
  const runtimeMajor = Number(process.versions.node.split(".")[0]);
  const coreChecks = [
    { id: "manifests", ok: validation.errors.length === 0, detail: validation.errors.join("; ") || "valid" },
    { id: "runtime", ok: runtimeMajor >= context.bundle.compatibility.runtime.minimumMajor, detail: `Node ${process.versions.node}` },
    { id: "platform", ok: context.bundle.compatibility.platforms.includes(platform()), detail: platform() },
    { id: "managed-state", ok: status.drift.length === 0, detail: status.installed ? `${status.drift.length} drift item(s)` : "not installed; repository is still valid" },
    { id: "live-cutover", ok: status.liveCutover.status !== "drift" && status.liveCutover.status !== "unknown-state", detail: status.liveCutover.status },
  ];
  return {
    ok: coreChecks.every((item) => item.ok),
    coreChecks,
    warnings: validation.warnings,
    optionalTools: status.tools,
    readinessSummary: status.readinessSummary,
    nextActions: [
      status.installed ? "Run agent-os status --json and follow each selected tool's readiness.actions." : "Run agent-os setup to review the platform-compatible deployment plan.",
      "Use agent-os install --tools <id> for a reviewed installation plan; it is preview-only unless explicitly confirmed.",
      platformExcludedTools(context).length ? `Skipped on ${platform()}: ${platformExcludedTools(context).map((tool) => tool.id).join(", ")}.` : "All selected tools are compatible with this platform.",
      context.previousState?.release ? "Use a pinned checkout with agent-os release for the next promotion or rollback."
        : platform() === "win32" ? "Live cutover remains macOS-only." : "Use agent-os live-cutover --legacy-root <legacy-root> to preview the separate Codex command cutover.",
    ],
  };
}

function requestedTools(context) {
  const ids = splitList(context.options.tools);
  if (!ids) return selectedTools(context);
  const toolMap = byId(context.bundle.tools.tools);
  return ids.map((id) => {
    const tool = toolMap.get(id);
    if (!tool) throw new Error(`unknown tool: ${id}`);
    if (tool.platforms && !tool.platforms.includes(platform())) throw new Error(`${id} is not supported on ${platform()}`);
    return tool;
  });
}

function installCommand(source) {
  if (source.pin === "manual-unresolved") return null;
  if (platform() === "win32" && source.kind === "homebrew") return null;
  if (source.kind === "homebrew") return { command: "brew", args: ["install", source.locator] };
  if (source.kind === "homebrew-cask") return platform() === "darwin" ? { command: "brew", args: ["install", "--cask", source.locator] } : null;
  if (source.kind === "npm") return { command: "npm", args: ["install", "--global", `${source.locator}@${source.pin}`] };
  if (source.kind === "python-package") return { command: "uv", args: ["tool", "install", `${source.locator}==${source.pin.replace(/-audited$/, "")}`] };
  if (source.kind === "git" && /^https:\/\//.test(source.locator)) return { command: "git", args: ["clone", "--depth", "1", source.locator, `<choose-destination-for-${source.id}>`] };
  return null;
}

function installPlan(context) {
  const sourceMap = byId(context.bundle.sources.sources);
  return requestedTools(context).map((tool) => {
    const source = sourceMap.get(tool.source);
    const command = installCommand(source);
    return { id: tool.id, source: source.id, pin: source.pin, status: command ? "review-required" : "manual-required", command: command ? [command.command, ...command.args].join(" ") : null, reason: command ? "Run only with --apply --reviewed-install after verifying current upstream provenance and license." : "This source is unresolved or unsupported; installation remains a human checkpoint." };
  });
}

function runChecked(command, args, label) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${label}: ${result.stderr?.trim() || `exit ${result.status}`}`);
  return result.stdout;
}

function vaultTools(context) {
  const wanted = new Set(requestedTools(context).map((tool) => tool.id));
  return context.bundle.secrets.requirements.filter((item) => wanted.has(item.tool) && item.class === "agent-vault");
}

async function vaultBindPlan(context) {
  const kind = context.options.kind ?? "agent-secrets";
  if (kind !== "agent-secrets") throw new Error("vault bind currently supports only --kind agent-secrets");
  if (!context.options.root || !isAbsolute(context.options.root)) throw new Error("vault bind requires an absolute --root under the selected home");
  const root = ensureUnder(context.userHome, context.options.root, "vault adapter root");
  const helper = context.options.helper ?? "scripts/agent-secrets";
  if (isAbsolute(helper)) throw new Error("vault adapter helper must be a relative path inside the adapter root");
  const candidate = { status: "configured", reason: null, root, helperPath: resolve(root, helper), recordIds: {} };
  const helperRelative = relative(root, candidate.helperPath);
  if (!helperRelative || helperRelative === ".." || helperRelative.startsWith(`..${sep}`)) throw new Error("vault adapter helper must be a relative path inside the adapter root");
  const inspected = await inspectVaultAdapter(context, candidate);
  if (inspected.status !== "available") throw new Error(`vault adapter metadata check failed: ${inspected.reason}`);
  return {
    apply: Boolean(context.options.apply),
    operation: "bind",
    adapter: { version: 1, kind, root: displayPath(context, root), helper, metadataCheck: "list", status: inspected.status, recordCount: inspected.records.size },
    config: displayPath(context, context.configPath),
    safety: "Metadata-only: no record is opened or decrypted.",
  };
}

async function applyVaultBind(context, plan) {
  const root = ensureUnder(context.userHome, context.options.root, "vault adapter root");
  const next = { ...context.config, vaultAdapter: { version: 1, kind: plan.adapter.kind, root, helper: plan.adapter.helper, recordIds: context.config.vaultAdapter?.recordIds ?? {} } };
  await atomicWrite(context.configPath, `${JSON.stringify(next, null, 2)}\n`);
}

async function vaultUnbindPlan(context) {
  const current = normalizeVaultAdapter(context);
  return {
    apply: Boolean(context.options.apply),
    operation: "unbind",
    adapter: { status: current.status, kind: current.status === "configured" ? "agent-secrets" : null },
    config: displayPath(context, context.configPath),
    safety: "Only Agent OS configuration changes; vault files are never modified.",
  };
}

async function applyVaultUnbind(context) {
  const next = { ...context.config, vaultAdapter: "" };
  await atomicWrite(context.configPath, `${JSON.stringify(next, null, 2)}\n`);
}

async function vaultPlan(context) {
  const requirements = vaultTools(context);
  return {
    vault: displayPath(context, context.vaultDir),
    apply: Boolean(context.options.apply),
    safe: Boolean(context.options.safe),
    requirements: requirements.map((item) => ({ tool: item.tool, names: item.names, inventory: displayPath(context, join(context.vaultDir, "tools", `${item.tool}.sops.yaml`)), env: displayPath(context, join(context.vaultDir, "tools", `${item.tool}.sops.env`)) })),
    operations: ["Create a new independent SOPS configuration and age recipient.", "Create encrypted non-secret inventory and env placeholders.", "Keep temporary plaintext in the vault tmp directory only for the encryption process, then remove it."],
    humanCheckpoint: "Do not enter real values until reviewing the generated encrypted records in the new user's vault.",
  };
}

async function encryptPlaceholder(context, recipient, target, content) {
  const tmpDir = join(context.vaultDir, "tmp");
  await mkdir(tmpDir, { recursive: true });
  const input = join(tmpDir, `${Date.now()}-${process.pid}.placeholder`);
  try {
    await atomicWrite(input, content);
    runChecked("sops", ["--encrypt", "--age", recipient, "--output", target, input], `encrypt ${target}`);
  } finally {
    await rm(input, { force: true });
  }
}

async function applyVaultInit(context) {
  if (context.options.safe) throw new Error("--safe never executes SOPS or age; run vault init without --safe after reviewing the preview");
  let recipient = context.options["age-recipient"];
  if (!recipient && !context.options["generate-age-key"]) throw new Error("vault init --apply requires --age-recipient or --generate-age-key");
  if (!recipient) {
    const keyPath = join(context.vaultDir, "age", "keys.txt");
    await mkdir(dirname(keyPath), { recursive: true });
    const output = runChecked("age-keygen", ["-o", keyPath], "generate an age key");
    await chmod(keyPath, 0o600);
    recipient = output.match(/age1[0-9a-z]+/)?.[0];
    if (!recipient) throw new Error("age-keygen did not return a public recipient");
  }
  await mkdir(join(context.vaultDir, "tools"), { recursive: true });
  await atomicWrite(join(context.vaultDir, ".sops.yaml"), `creation_rules:\n  - path_regex: ^tools/.*\\.sops\\.(yaml|env)$\n    age: ${recipient}\n`);
  for (const requirement of vaultTools(context)) {
    const inventory = `tool: ${requirement.tool}\naccess_class: agent-vault\nvariables:\n${requirement.names.map((name) => `  ${name}: __SET_LOCALLY_WITH_SOPS__`).join("\n")}\n`;
    const env = `${requirement.names.map((name) => `${name}=__SET_LOCALLY_WITH_SOPS__`).join("\n")}\n`;
    await encryptPlaceholder(context, recipient, join(context.vaultDir, "tools", `${requirement.tool}.sops.yaml`), inventory);
    await encryptPlaceholder(context, recipient, join(context.vaultDir, "tools", `${requirement.tool}.sops.env`), env);
  }
  const leftovers = await readdir(join(context.vaultDir, "tmp"));
  if (leftovers.length) throw new Error("vault tmp cleanliness check failed");
}

async function vaultValidate(context, verifyCrypto = false) {
  const requirements = vaultTools(context);
  const results = [];
  for (const item of requirements) {
    const inventory = join(context.vaultDir, "tools", `${item.tool}.sops.yaml`);
    const env = join(context.vaultDir, "tools", `${item.tool}.sops.env`);
    const inventoryEncrypted = await readText(inventory, "").then((content) => /(^|\n)sops:/.test(content));
    const envEncrypted = await readText(env, "").then((content) => /(^|\n)sops:/.test(content));
    let crypto = "not-requested";
    if (verifyCrypto && await exists(inventory)) {
      if (context.options.safe) throw new Error("--safe never decrypts vault records");
      runChecked("sops", ["--decrypt", "--output", "/dev/null", inventory], `validate ${item.tool} inventory`);
      runChecked("sops", ["--decrypt", "--output", "/dev/null", env], `validate ${item.tool} env`);
      crypto = "verified-without-printing";
    }
    results.push({ tool: item.tool, inventory: inventoryEncrypted ? "encrypted" : await exists(inventory) ? "not-sops" : "missing", env: envEncrypted ? "encrypted" : await exists(env) ? "not-sops" : "missing", crypto });
  }
  const tmpDir = join(context.vaultDir, "tmp");
  let tmpClean = true;
  try { tmpClean = (await readdir(tmpDir)).length === 0; } catch (error) { if (error.code !== "ENOENT") throw error; }
  return { ok: await exists(join(context.vaultDir, ".sops.yaml")) && tmpClean && results.every((item) => item.inventory === "encrypted" && item.env === "encrypted"), vault: displayPath(context, context.vaultDir), tmpClean, requirements: results };
}

async function uninstallPlan(context) {
  if (!context.previousState) return [];
  const operations = [];
  for (const item of context.previousState.managed ?? []) {
    if (context.hostContract?.rules?.mode === "host-owned" && item.id === "codex:allow-rules" && isAbsolute(item.path) && ensureUnder(context.userHome, item.path, "managed-state target") === item.path) {
      operations.push({ ...item, status: "preserved-host-owned", reason: context.hostContract.rules.reason });
      continue;
    }
    if (!isAbsolute(item.path) || ensureUnder(context.userHome, item.path, "managed-state target") !== item.path
        || await symlinkAncestor(item.path)) {
      operations.push({ ...item, status: "conflict", reason: "refusing aliased managed-state target or symlink ancestor" });
      continue;
    }
    if (item.kind === "symlink") {
      try {
        const info = await lstat(item.path);
        if (!info.isSymbolicLink() || (await readlink(item.path)) !== item.linkTarget) operations.push({ ...item, status: "conflict", reason: "managed symlink drifted" });
        else operations.push({ ...item, status: "remove-symlink" });
      } catch (error) {
        if (error.code === "ENOENT") operations.push({ ...item, status: "already-missing" });
        else throw error;
      }
      continue;
    }
    try {
      if (!(await lstat(item.path)).isFile()) {
        operations.push({ ...item, status: "conflict", reason: "expected a regular managed file" });
        continue;
      }
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    const current = await readText(item.path, null);
    if (current === null) {
      operations.push({ ...item, status: "already-missing" });
      continue;
    }
    if (item.kind === "managed-block") {
      let block;
      try { block = extractBlock(current); }
      catch (error) {
        operations.push({ ...item, status: "conflict", reason: error.message });
        continue;
      }
      if (!block || hash(block.text) !== item.blockHash) operations.push({ ...item, status: "conflict", reason: "managed block drifted" });
      else operations.push({ ...item, status: "remove-block", current, next: removeBlock(current) });
    } else if (hash(current) !== item.hash) operations.push({ ...item, status: "conflict", reason: "managed file drifted" });
    else operations.push({ ...item, status: "remove-file", current });
  }
  return operations;
}

async function applyUninstall(context, plan) {
  if (plan.some((item) => item.status === "conflict")) throw new Error("refusing uninstall while managed files have drifted");
  const timestamp = new Date().toISOString().replaceAll(":", "-");
  for (const operation of plan) {
    if (operation.status === "remove-symlink") {
      await rm(operation.path, { force: true });
      continue;
    }
    if (!operation.current) continue;
    await atomicWrite(backupTarget(context.stateDir, operation.path, timestamp), operation.current);
    if (operation.status === "remove-block") {
      if (operation.next) await atomicWrite(operation.path, operation.next);
      else await rm(operation.path, { force: true });
    } else if (operation.status === "remove-file") {
      await rm(operation.path, { force: true });
    }
  }
  const retainedPaths = new Set(plan.filter((item) => item.status === "preserved-host-owned").map((item) => item.path));
  const state = { ...context.previousState, managed: (context.previousState.managed ?? []).filter((item) => retainedPaths.has(item.path)), uninstalledAt: new Date().toISOString() };
  await atomicWrite(context.statePath, `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

function printHuman(object) {
  if (object.operations) {
    if (object.profile) {
      console.log(`Profile: ${object.profile}`);
      console.log(`Packs: ${object.packs.join(", ")}`);
      console.log(`Hosts: ${object.hosts.join(", ")}`);
    }
    for (const operation of object.operations) console.log(`${operation.status.padEnd(10)} ${operation.path}${operation.reason ? ` — ${operation.reason}` : ""}`);
    for (const conflict of object.conflicts ?? []) console.log(`conflict   ${conflict}`);
    console.log(object.apply ? "Apply requested." : "Preview only; no files changed.");
    return;
  }
  console.log(JSON.stringify(object, null, 2));
}

async function main(options = parseArgs(process.argv.slice(2)), locked = false) {
  const command = options._[0] ?? "help";
  if (options["adopt-matching-instructions"] && (command !== "release" || options.supervised ||
      options["adopt-existing"] || options["accept-instruction-drift"] ||
      options["handoff-unselected"] || options["consolidate-context-overlay"])) {
    throw new Error("--adopt-matching-instructions requires a manual release without other ownership overrides");
  }
  if (["help", "--help", "-h"].includes(command)) {
    console.log("Usage: agent-os <setup|install|vault|status|doctor|update|reconcile-instructions|reconcile-ownership|safe-uninstall|live-cutover|live-rollback|render-tool|validate> [--profile ID] [--host-contract REPO_RELATIVE_JSON] [--packs a,b] [--tools a,b] [--hosts codex,claude-code] [--home PATH] [--legacy-root PATH] [--safe] [--adopt-existing] [--apply] [--json]");
    console.log("Release: agent-os release --revision FULL_SHA [--adopt-matching-instructions] [--apply --plan-digest SHA256] [--json]");
    console.log("Supervised: agent-os release --source-root PATH --revision FULL_SHA --supervised [--apply --transaction-id UUID --plan-digest SHA256] [--json]");
    console.log("Recovery: agent-os recover-release --receipt UUID.json [--apply] [--json]");
    console.log("Find capabilities and policy: agent-os guide --help");
    console.log("Host memory: agent-os memory --help");
    console.log("Execution supervisor: agent-os execution help");
    console.log("Context tools: agent-os context help");
    console.log("Optional setup/update target: --claude-context-rule installs the shared CLI route in the independent Claude user rules directory.");
    console.log("Vault adapters: agent-os vault bind --kind agent-secrets --root /absolute/path [--helper scripts/agent-secrets] [--apply]; agent-os vault unbind [--apply]");
    return;
  }

  if (command === "recover-release") {
    const userHome = resolve(options.home ?? homedir());
    const stateDir = ensureUnder(userHome, options["state-dir"] ?? join(userHome, ".agent-os"), "state directory");
    const ctx = { userHome, stateDir, statePath: join(stateDir, "state.json"), symlinkAncestor };
    const recover = () => recoverRelease(ctx, options.receipt, options.apply);
    const result = options.apply ? await withReleaseLock(ctx, options.receipt, true, recover) : await recover();
    console.log(JSON.stringify(result, null, options.json ? 0 : 2));
    if (result.status === "conflict") process.exitCode = 1;
    return;
  }
  if (options["source-root"] !== undefined) {
    if (command !== "release" || !isAbsolute(options["source-root"]) || options.apply && !options.supervised) {
      throw new Error("--source-root requires a release preview or supervised apply and an absolute checkout");
    }
    REPO_ROOT = resolve(options["source-root"]);
    releaseSource(options.revision);
  }
  if (options.supervised) {
    if (command !== "release" || options["adopt-existing"] || options["handoff-unselected"] ||
        options["accept-instruction-drift"] || options["consolidate-context-overlay"] || options.config) {
      throw new Error("supervised release cannot override ownership, config or drift");
    }
    options["transaction-id"] ??= randomUUID();
    transactionId(options["transaction-id"] + ".json");
  }
  const bundle = await loadBundle();
  const validation = await validateBundle(bundle);
  if (command === "validate") {
    try {
      const { policyViews } = await import("./guide-policy.mjs");
      await policyViews(REPO_ROOT, bundle);
    } catch (error) {
      validation.errors.push(error.message);
    }
    const result = { ok: validation.errors.length === 0, ...validation };
    options.json ? console.log(JSON.stringify(result)) : printHuman(result);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (command === "render-tool") {
    const id = options._[1];
    const tool = bundle.tools.tools.find((item) => item.id === id);
    if (!tool) throw new Error("Usage: agent-os render-tool <tool-id>");
    if (options["host-contract"] !== undefined) {
      const path = await sourcePath(options["host-contract"], "--host-contract");
      const selection = await loadSelection(path, { tools: bundle.tools.tools, commands: bundle.commands.commands, skills: bundle.skills.skills });
      if (!selection.tools.includes(id)) throw new Error(`tool is not selected by the host contract: ${id}`);
      const variant = selection.variants.tools?.[id];
      if (variant) {
        process.stdout.write(await readText(options.routing ? variant.routingSource : variant.skillSource));
        return;
      }
    }
    const source = byId(bundle.sources.sources).get(tool.source);
    process.stdout.write(options.routing ? await readText(join(REPO_ROOT, "templates", "local-tools", tool.id, "routing.md")) : renderToolSkill(tool, source));
    return;
  }
  if (validation.errors.length) throw new Error(`invalid manifests: ${validation.errors.join("; ")}`);

  const preferState = ["status", "doctor", "update", "release", "reconcile-instructions", "reconcile-ownership", "safe-uninstall", "uninstall", "live-cutover", "live-rollback"].includes(command);
  const context = await resolveContext(bundle, options, preferState);
  // All supported writers share one lock, acquired before reloading their
  // ledger/config snapshot. A crashed writer's lock needs explicit inspection;
  // never guess that an existing lock is stale and steal its authority.
  if (options.apply && context.previousState?.release && ["live-cutover", "live-rollback"].includes(command)) {
    throw new Error("the legacy cutover is superseded; use a pinned release promotion or recovery");
  }
  if (options.supervised && options.apply && !locked) {
    if (!context.previousState) throw new Error("supervised release requires an existing ledger");
    return withReleaseLock({ ...context, symlinkAncestor }, options["transaction-id"] + ".json", false, () => main(options, true));
  }
  if (options.apply && !locked) {
    if (["reconcile-ownership", "reconcile-instructions"].includes(command) && !context.previousState) throw new Error("refusing reconciliation without an ownership ledger");
    if (await symlinkAncestor(join(context.stateDir, "lifecycle.lock"))) throw new Error("refusing lifecycle state through a symlink ancestor");
    await mkdir(context.stateDir, { recursive: true });
    const lockPath = join(context.stateDir, "lifecycle.lock");
    try { await mkdir(lockPath); }
    catch (error) {
      if (error.code === "EEXIST") throw new Error("another Agent OS lifecycle operation holds the lock; inspect the active writer before removing a stale lock");
      throw error;
    }
    try { return await main(options, true); }
    finally { await rmdir(lockPath); }
  }
  if (platform() === "win32" && ["live-cutover", "live-rollback"].includes(command)) {
    throw new Error(`${command} is not supported on Windows.`);
  }

  if (command === "install") {
    const plan = { apply: Boolean(options.apply), reviewedInstall: Boolean(options["reviewed-install"]), safe: Boolean(options.safe), installs: installPlan(context) };
    if (options.apply) {
      if (options.safe) throw new Error("--safe forbids installation; use the reviewed install flow without --safe after reviewing its plan");
      if (!options["reviewed-install"]) throw new Error("install --apply requires --reviewed-install");
      for (const item of plan.installs) {
        if (item.status !== "review-required") throw new Error(`${item.id} cannot be installed automatically: ${item.reason}`);
        const source = byId(bundle.sources.sources).get(bundle.tools.tools.find((tool) => tool.id === item.id).source);
        const install = installCommand(source);
        runChecked(install.command, install.args, `install ${item.id}`);
      }
    }
    options.json ? console.log(JSON.stringify(plan)) : printHuman(plan);
    return;
  }

  if (command === "vault") {
    const subcommand = options._[1] ?? "help";
    if (subcommand === "bind") {
      const plan = await vaultBindPlan(context);
      if (options.apply) await applyVaultBind(context, plan);
      options.json ? console.log(JSON.stringify(plan)) : printHuman(plan);
      return;
    }
    if (subcommand === "unbind") {
      const plan = await vaultUnbindPlan(context);
      if (options.apply) await applyVaultUnbind(context);
      options.json ? console.log(JSON.stringify(plan)) : printHuman(plan);
      return;
    }
    if (subcommand === "init") {
      const plan = await vaultPlan(context);
      if (options.apply) await applyVaultInit(context);
      options.json ? console.log(JSON.stringify(plan)) : printHuman(plan);
      return;
    }
    if (subcommand === "validate") {
      const report = await vaultValidate(context, Boolean(options["verify-crypto"]));
      options.json ? console.log(JSON.stringify(report)) : printHuman(report);
      if (!report.ok) process.exitCode = 1;
      return;
    }
    throw new Error("Usage: agent-os vault <bind|unbind|init|validate> [--tools a,b] [--kind agent-secrets] [--root PATH] [--helper PATH] [--age-recipient age1…] [--generate-age-key] [--apply]");
  }

  if (command === "release") {
    await release(context);
    return;
  }
  if (command === "setup" || command === "update") {
    if (options.apply && context.previousState?.release) throw new Error("this host is release-managed; promote a pinned checkout with agent-os release");
    const plan = await buildPlan(context);
    const summary = planSummary(context, plan);
    if (options.apply) await applyPlan(context, plan);
    options.json ? console.log(JSON.stringify(summary)) : printHuman(summary);
    return;
  }
  if (command === "reconcile-ownership") {
    const plan = await ownershipReconciliationPlan(context);
    const summary = {
      apply: Boolean(options.apply),
      operations: plan.map(({ id, path, status, reason }) => ({ id, path: displayPath(context, path), status, reason: reason ?? null })),
      conflicts: plan.filter((item) => item.status === "conflict").map((item) => `${displayPath(context, item.path)}: ${item.reason}`),
    };
    if (options.apply) await applyOwnershipReconciliation(context, plan);
    options.json ? console.log(JSON.stringify(summary)) : printHuman(summary);
    return;
  }
  if (command === "reconcile-instructions") {
    const plan = await instructionReconciliationPlan(context);
    const summary = {
      apply: Boolean(options.apply),
      operations: plan.map(({ id, path, status, reason }) => ({ id, path: displayPath(context, path), status, reason: reason ?? null })),
      conflicts: plan.filter((item) => item.status === "conflict").map((item) => `${displayPath(context, item.path)}: ${item.reason}`),
    };
    if (options.apply) await applyInstructionReconciliation(context, plan);
    options.json ? console.log(JSON.stringify(summary)) : printHuman(summary);
    return;
  }
  if (command === "live-cutover") {
    const plan = await liveCutoverPlan(context);
    const summary = { apply: Boolean(options.apply), mode: plan.mode, operations: plan.operations.map(({ path, status, reason }) => ({ path, status, reason: reason ?? null })), conflicts: plan.conflicts };
    if (options.apply) await applyLiveCutover(context, plan);
    options.json ? console.log(JSON.stringify(summary)) : printHuman(summary);
    return;
  }
  if (command === "live-rollback") {
    const plan = await liveRollbackPlan(context);
    const summary = { apply: Boolean(options.apply), mode: plan.mode, operations: plan.operations.map(({ path, status, reason }) => ({ path, status, reason: reason ?? null })), conflicts: plan.conflicts };
    if (options.apply) await applyLiveRollback(context, plan);
    options.json ? console.log(JSON.stringify(summary)) : printHuman(summary);
    return;
  }
  if (command === "status") {
    const result = await statusReport(context, Boolean(options.catalog));
    options.json ? console.log(JSON.stringify(result)) : printHuman(result);
    return;
  }
  if (command === "doctor") {
    const result = await doctorReport(context);
    options.json ? console.log(JSON.stringify(result)) : printHuman(result);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (command === "safe-uninstall" || command === "uninstall") {
    const plan = await uninstallPlan(context);
    const summary = { apply: Boolean(options.apply), operations: plan.map(({ path, status, reason }) => ({ path: displayPath(context, path), status, reason: reason ?? null })) };
    if (options.apply) await applyUninstall(context, plan);
    options.json ? console.log(JSON.stringify(summary)) : printHuman(summary);
    return;
  }
  throw new Error(`unknown command: ${command}`);
}

async function dispatch() {
  if (process.argv[2] === "execution") {
    const { execute } = await import("./execution/index.mjs");
    console.log(JSON.stringify(await execute(process.argv.slice(3))));
    return;
  }
  if (process.argv[2] === "memory") {
    const { memory } = await import("./memory.mjs");
    process.exitCode = await memory(process.argv.slice(3));
    return;
  }
  if (process.argv[2] === "templates") {
    const { templates } = await import("../scripts/workflow-templates/cli.mjs");
    const result = await templates(REPO_ROOT, process.argv.slice(3));
    console.log(JSON.stringify(result));
    if (process.argv.includes("--apply") && (result.applied === false || result.held || result.conflicts?.length || result.pending > 0)) process.exitCode = 2;
    return;
  }
  if (process.argv[2] === "guide") {
    const { guide } = await import("./guide.mjs");
    console.log(await guide(REPO_ROOT, await loadBundle(), process.argv.slice(3)));
    return;
  }
  if (process.argv[2] === "context") {
    const { context } = await import("./context/index.mjs");
    process.exitCode = await context(process.argv.slice(3));
  } else await main();
}

dispatch().catch((error) => {
  if (process.argv[2] === "context") {
    console.error(JSON.stringify({ error: error.message.slice(0, 1000), code: error.code, signal: error.signal }));
    process.exitCode = Number.isInteger(error.code) && error.code > 0 && error.code < 256 ? error.code : 1;
  } else {
    console.error(`agent-os: ${error.message}`);
    process.exitCode = 1;
  }
});

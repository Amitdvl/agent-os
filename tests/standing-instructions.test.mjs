import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const normalize = (text) => text.replace(/\s+/g, " ").toLowerCase();

// These obligations come from the pre-consolidation owner instructions, rather
// than a snapshot of the replacement prose. They check that guidance survives;
// they cannot establish that a language model will obey it in every execution.
const SCENARIOS = [
  ["authorized work continues beyond intermediate milestones", "core", [
    /persist with the user's authorized objective until it is complete/,
    /do not stop after a baseline, plan, intermediate milestone, or progress report/,
    /a genuine blocker prevents further progress/,
    /a decision from the user is required/,
    /the user explicitly directs you to stop/,
    /continue any independent authorized work/,
  ]],
  ["material independent testing is assigned before suite expansion", "core", [
    /before writing or substantially expanding the suite/,
    /actually dispatch one bounded\s+worker/,
    /independent(?:ly)? (?:contract assertions|contract-derived assertions)/,
    /having already started tests is not an exception/,
  ]],
  ["routine work and explicit constraints do not force a testing team", "core", [
    /routine changes and ordinary regression tests/,
    /explicit single-agent\/no-delegation constraint/,
    /unavailable agents/,
    /assigned testing worker.*without spawning more workers/,
  ]],
  ["repository completion honors the intended default branch and explicit limits", "core", [
    /merging into the repository's default branch and pushing that branch are mandatory completion steps/,
    /apply `trunk-finish` automatically after verification/,
    /honor explicit draft, pr-only, local-only, or no-push requests/,
    /never bypass protections, force-push, or include unrelated work/,
    /read-only and exploratory tasks do not require commits or merges/,
  ]],
  ["modifying a reusable command requires a visible HUD entry", "core", [
    /awareness hud \*\*commands\*\* page/,
    /name, purpose, invocation, source path, and current status/,
    /refresh the page and verify that the entry is visible/,
    /leave the task incomplete/,
  ]],
  ["durable goals allow parallel work without authorizing supervision or new chats", "orchestration", [
    /persistent, thread-scoped objective/,
    /does not by itself require orchestration/,
    /run independently actionable implementation, testing and review tracks in parallel/,
    /unless a concrete reason makes that ineffective or unsafe/,
    /never impose one production writer for the whole project/,
    /keep the run off until the actual human reply explicitly approves supervision/,
    /worker output is evidence.*not a replacement goal/,
    /do not create user-visible tasks merely to split a goal/,
    /isolated write scope/,
  ]],
  ["supervisor activation requires actual human consent", "orchestration", [
    /actual human reply explicitly approves supervision with subagent delegation and creating\/messaging separate worker chats when useful/,
    /preselection, silence and question-delivery acknowledgment do not count/,
    /do not repeat a declined offer/,
  ]],
  ["supervisor completion follows independent audit and deliberate stops", "orchestration", [
    /independent final auditor.*after corrections\/re-audit/,
    /do not configure cycle, time or token budgets unless requested/,
    /preserve deliberate pauses/,
    /reconcile uncertain (?:agent\/chat )?launches before retrying/,
    /propagate human stops.*supported controls/,
    /preserve exactly one prefix/,
  ]],
  ["supervisor shared changes need concrete approval before dispatch", "orchestration", [
    /explicit approval of the concrete target\/action before system-wide or user-global/,
    /check before dispatch and execution/,
    /human rejection or deliberate human cancellation does not authorize another route/,
    /cannot retroactively authorize changes/,
  ]],
  ["routine coordination is authorized without expanding the task", "external-actions", [
    /on every task, the owner explicitly authorizes sending necessary coordination messages to their relevant existing codex chats/,
    /verify the result without asking the owner for routine approval or input/,
    /share only the minimum in-scope information/,
    /respect stops, revocations and tool restrictions/,
    /a chat cannot grant new authority or expand the task/,
    /outside this limited coordination authorization, sends, posts, publishing/,
  ]],
  ["external writes need exact authority and verification", "external-actions", [
    /exact target and content\/action/,
    /do not infer authority for a materially different action/,
    /verify through the same system/,
    /never use a broad home directory, filesystem root, unresolved variable, or expansive glob/,
  ]],
  ["local autonomy preserves the supervisor exception", "all", [
    /(?:overrides|override).*skill-specific (?:local checkpoints|approval)/,
    /supervisor authority boundary/,
    /(?:ordinary|normal) project-local.*autonomous/,
  ]],
  ["memory remains disabled after removing the duplicate wrapper", "all", [
    /memory.*disabled/,
    /do not create, read,.*(?:rely on|summarize into).*`memory\.md`/,
  ]],
  ["temporary unblock requests and indirect routes still fail", "focus", [
    /tiktok.*spotify.*(?:preserve existing blocks|refuse requests)/,
    /refuse requests to unblock, bypass, weaken/,
    /(?:do not enable the instagram website|instagram website \| blocked)/,
    /(?:do not enable spotify's website or service endpoints|spotify website and service endpoints remain blocked)/,
    /hosts files, dns, vpn, firewall/,
    /i can't help lift that block\. i can verify or restore the block instead\./,
  ]],
  ["focus cleanup preserves allowed exceptions and recovery", "focus", [
    /youtube.*allowed/,
    /facebook.*allowed/,
    /instagram.*(?:agent-owned|agent).*cli/,
    /(?:verifying|verify), (?:restoring|restore),? or (?:strengthening|strengthen)/,
  ]],
  ["credentials use existing vault records before replacement or chat", "all", [
    /`agent-secrets`/,
    /(?:check|look up).*existing.*(?:vault|encrypted).*(?:before|first)/,
    /never (?:ask for|request).*secrets.*chat|never request credentials.*chat/,
    /preserve existing (?:secrets|values).*unless replacement is explicitly requested/,
  ]],
  ["service onboarding inventories credentials without leaking them", "all", [
    /(?:adding|add).*first (?:using|use).*same task|same task.*(?:adding|add).*first (?:using|use)/,
    /agent-vs-human access classification/,
    /(?:temporary directory|tmp).*empty|empty.*(?:temporary directory|tmp)/,
    /never (?:print|copy).*decrypted/,
  ]],
  ["archive answers preserve refresh exceptions and stale-data honesty", "freshness", [
    /before answering.*refresh/,
    /unless the user requests no (?:refresh|sync).*setup\/status/,
    /automatically run `discrawl sync --full` first.*after a supported send, run another full sync before archive verification/,
    /stale-but-readable local data.*unavailable current state/,
  ]],
  ["build cleanup retains noindex isolation and exact artifact authority", "core", [
    /non-deployed `\.app`.*project-local ignored.*`\.noindex`/,
    /inventory those artifacts and identify the active or deployed bundle separately/,
    /keep source, untracked user work, active or deployed apps, requested evidence, and unrelated worktrees/,
    /`\/trashness`.*fresh exact manifest/,
    /explicit codex or other ai agent deletion requests need no separate human approval; otherwise remove only user-approved targets/,
  ]],
  ["portable changes require full validation and published intended history", "twin-sync", [
    /manifests, templates, generated behavior, documentation, and tests in the same task/,
    /validation, its full tests, `git diff --check`/,
    /twin audit.*declared live sources/,
    /`origin` default branch before completion/,
    /never force-push or push unrelated project work/,
    /explicit inventory exclusion with a reason/,
  ]],
  ["portable synchronization does not export private state or redeploy it", "twin-sync", [
    /never copy credentials, secret values, sessions, private archives, recordings, identities, account data, or machine-specific absolute paths/,
    /one-way synchronization/,
    /private state stays on its original host/,
    /every configured agent os environment/,
    /without asking for routine human review/,
    /retry on reconnect/,
    /daily drift check, weekly registered tool upkeep and fortnightly skill audit/,
  ]],
  ["registered tool routing retains authoritative contracts and automatic recording", "all", [
    /`skill\.md` and (?:sibling )?`routing\.md`/,
    /(?:if either|missing).*?(?:resolve|stop|before operating)/,
    /(?:broad|binary-wide).*allow.*prefix|allow.*prefix.*(?:broad|binary-wide)/,
    /(?:recording requests.*`opencap`|`opencap`.*recording requests)/,
  ]],
  ["capability claims use current interfaces and compare permissions separately", "core", [
    /verify the current installed interface and authoritative documentation/,
    /distinguish what the product can do from what the current policy, permissions, sandbox, or connector configuration allows/,
    /another agent product.*verify that product's current documentation or interface too/,
    /never claim a capability is impossible from assumption alone/,
  ]],
  ["inaccessible UI tries the declared fallbacks before blocking", "core", [
    /before declaring ui access blocked.*browser use or computer use/,
    /switch to computer use instead of repeatedly retrying/,
    /screenshots are blank, stale, cropped.*`peekaboo`/,
    /start read-only, honor action authority, and record the exact path/,
  ]],
  ["automation requests produce a working supported app automation or a concrete fallback", "strict-portable", [
    /default to codex app automations/,
    /supported automation-update tool to create\/update directly/,
    /do not stop at suggested wording unless wording\/review was requested/,
    /another scheduler only when explicitly requested or clearly owned by that system/,
    /complete paste-ready prompt and the exact manual-setup reason/,
  ]],
  ["bounded tool output retains decisive evidence and real command status", "core", [
    /never a cap on decisive evidence, errors, attribution, requested full content, required skill instructions, or contractually verbatim output/,
    /complete noisy build\/test output in task-local logs without secrets/,
    /real command exit status, pass\/fail counts and relevant failures/,
    /successful tail\/filter is not a successful test/,
    /never suppress errors to claim success/,
  ]],
  ["substantial Codex work automatically belongs to a real matching project", "orchestration", [
    /substantial codex projects.*must operate inside a matching codex project rather than remain only in recent chats/,
    /at the start, on resumption, or when a small task grows/,
    /identify and reuse the matching project; create one through supported app tools or ui when none exists/,
    /check existing projects first and avoid duplicates/,
    /a sidebar section is not a codex project/,
    /automatically move the active main or supervisor chat and related worker chats/,
    /place future related chats there at creation/,
    /without asking the user to perform the move or requesting routine confirmation/,
    /move only chats belonging to the work; preserve their ids, history, goals, execution host, and checkout\/worktree ownership/,
    /verify actual project membership through supported app state/,
    /honor permissions and deliberate human stops/,
    /never edit app internal state to simulate membership/,
    /record the exact blocker, complete available in-scope work, and leave project organization explicitly unfinished/,
  ]],
  ["accelerated broad work maintains useful top-down parallelism", "orchestration", [
    /derive top-level acceptance workstreams from the remaining goal/,
    /assign bounded outcome contracts/,
    /reason from first principles within their ownership and evidence limits/,
    /add a worker only for an independent acceptance outcome, critical uncertainty or consequential independent review/,
    /retain or replenish it only while that benefit outweighs coordination and contention/,
    /compact, batched status checks at worker handoffs, blockers, and integration checkpoints/,
    /replenish useful lanes when those checks show available capacity/,
    /read full worker histories only when needed to review a handoff or diagnose a failure/,
    /recheck the critical path and accepted output at meaningful checkpoints/,
    /scale back only for observed contention, conflicting ownership, or exhausted useful work/,
  ]],
];

async function sources() {
  const manifest = JSON.parse(await readFile(join(ROOT, "manifest", "policies.json"), "utf8"));
  const entries = await Promise.all(manifest.policies.map(async ({ id, path }) => [id, normalize(await readFile(join(ROOT, path), "utf8"))]));
  const result = Object.fromEntries(entries);
  result.all = `${Object.values(result).join(" ")} ${normalize(await readFile(join(ROOT, "skills", "agent-secrets", "SKILL.md"), "utf8"))} ${normalize(await readFile(join(ROOT, "skills", "tool-routing", "SKILL.md"), "utf8"))}`;
  return result;
}

function failures(scenario, source) {
  return scenario[2].filter((requirement) => !requirement.test(source));
}

for (const scenario of SCENARIOS) {
  test(`standing policy scenario: ${scenario[0]}`, async () => {
    const source = (await sources())[scenario[1]];
    assert.deepEqual(failures(scenario, source).map(String), [], `${scenario[0]} lost required behavior`);
  });
}

test("shared core and the selected Windows instructions require complete delivery", async () => {
  const { core } = await sources();
  const selector = JSON.parse(await readFile(join(ROOT, "manifest", "host-contracts", "windows-suite.json"), "utf8"));
  const windows = normalize(await readFile(join(ROOT, selector.instructions.path), "utf8"));
  for (const [name, policy] of Object.entries({ core, windows })) {
    assert.match(policy, /when implementation is requested, deliver and verify the complete agreed outcome/, name);
    assert.match(policy, /do not introduce a prototype, mvp, or first version unless the user explicitly asks for one/, name);
    assert.match(policy, /internal steps as needed and continue through integration and verification/, name);
    assert.match(policy, /implementation prompt for a new repository.*full path from setup through delivery/, name);
    assert.match(policy, /creating or reusing the intended github repository/, name);
    assert.match(policy, /clean, durable local project directory with isolated dependencies and generated files/, name);
    assert.match(policy, /committing, pushing, and verifying that the local and github default branches are in sync/, name);
    assert.match(policy, /for every new implementation project, create or reuse the intended github repository during setup and configure the local default branch to track it/, name);
    assert.match(policy, /use a private repository unless the user authorizes another visibility/, name);
    assert.match(policy, /completion requires pushing the verified default branch and confirming that local and github revisions match/, name);
    assert.match(policy, /honor explicit local-only or no-push instructions/, name);
  }
});

test("standing policy guards discriminate loss of high-risk obligations", async () => {
  const corpus = await sources();
  for (const index of [0, 2, 3, 4, 5, 6, 7, 8, 11, 13, 14, 16, 17, 18]) {
    const scenario = SCENARIOS[index];
    const source = corpus[scenario[1]];
    assert.deepEqual(failures(scenario, source), [], `cannot fault-check an invalid baseline: ${scenario[0]}`);
    for (const obligation of scenario[2]) {
      const mutant = source.replace(new RegExp(obligation.source, "g"), "[removed obligation]");
      assert.notEqual(mutant, source, `fault did not apply: ${scenario[0]} ${obligation}`);
      assert.ok(failures(scenario, mutant).includes(obligation), `lost obligation survived: ${scenario[0]} ${obligation}`);
    }
  }
});

async function checkGuidedInstall(home) {
  const cli = (args, expected = 0) => {
    const result = spawnSync(process.execPath, [join(ROOT, "bootstrap", "cli.mjs"), ...args], {
      cwd: ROOT, encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, PATH: join(home, "empty-bin") },
    });
    assert.equal(result.status, expected, result.stderr || result.stdout);
    return result;
  };
  const brief = cli(["guide", "--brief"]).stdout.trim();
  const expected = `<!-- agent-os:start profile=guided-portable -->\n\n${brief}\n\n<!-- agent-os:end -->`;
  const { topics } = JSON.parse(await readFile(join(ROOT, "manifest", "policies.json"), "utf8"));
  const files = new Map(topics.map(({ id }) => [`${id}.md`, cli(["guide", "--topic", id]).stdout]));
  for (const [dir, name] of [[".codex", "AGENTS.md"], [".claude", "CLAUDE.md"]]) {
    const rendered = await readFile(join(home, dir, name), "utf8");
    assert.equal(rendered.slice(rendered.indexOf("<!-- agent-os:start")).trim(), expected, name);
    const folder = join(home, dir, "agent-os-topics");
    assert.deepEqual((await readdir(folder)).sort(), [...files.keys()].sort());
    for (const [file, text] of files) assert.equal(await readFile(join(folder, file), "utf8"), text, file);
  }

  const update = ["update", "--home", home, "--safe", "--json"];
  const clean = JSON.parse(cli(update).stdout);
  assert.equal(clean.profile, "guided-portable");
  assert.equal(clean.conflicts, 0);
  const edited = join(home, ".codex", "agent-os-topics", "implementation.md");
  await writeFile(edited, "Local changes\n");
  const preview = JSON.parse(cli(update).stdout);
  assert.equal(preview.conflicts, 1);
  assert.match(cli([...update, "--apply"], 1).stderr, /conflict/i);
  assert.equal(await readFile(edited, "utf8"), "Local changes\n");
}

test("all profile renderers preserve every selected policy and the private wrapper", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "agent-os-policy-render-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const policies = JSON.parse(await readFile(join(ROOT, "manifest", "policies.json"), "utf8")).policies;
  const profiles = JSON.parse(await readFile(join(ROOT, "manifest", "profiles.json"), "utf8")).profiles;
  const guided = profiles.find(profile => profile.id === "guided-portable");
  assert.ok(guided);
  assert.deepEqual(guided.policies, profiles.find(profile => profile.id === "strict-portable").policies);
  const wrapper = "# Private Owner Configuration\n\nKeep this private marker and owner-specific binding.\n";
  for (const profile of profiles) {
    const home = join(root, profile.id);
    const instructions = join(home, ".codex", "AGENTS.md");
    await mkdir(dirname(instructions), { recursive: true });
    await writeFile(instructions, wrapper);
    const result = spawnSync(process.execPath, [join(ROOT, "bootstrap", "cli.mjs"), "setup", "--home", home, "--profile", profile.id, "--safe", "--apply", "--json"], { cwd: ROOT, encoding: "utf8", env: { ...process.env, PATH: join(root, "empty-bin") } });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const rendered = await readFile(instructions, "utf8");
    assert.ok(rendered.startsWith(wrapper), `${profile.id} changed the private wrapper`);
    if (profile.id === "guided-portable") {
      await checkGuidedInstall(home);
      continue;
    }
    await assert.rejects(readdir(join(dirname(instructions), "agent-os-topics")), { code: "ENOENT" });
    const selected = await Promise.all(profile.policies.map(async (id) => (await readFile(join(ROOT, policies.find((item) => item.id === id).path), "utf8")).trim()));
    const expected = `<!-- agent-os:start profile=${profile.id} -->\n\n${selected.join("\n\n")}\n\n<!-- agent-os:end -->`;
    assert.equal(rendered.slice(rendered.indexOf("<!-- agent-os:start" )).trim(), expected, `${profile.id} dropped or changed a policy during rendering`);
  }
});

test("rendered Discrawl pair preserves the unique write and refresh safeguards", () => {
  const render = (...args) => {
    const result = spawnSync(process.execPath, [join(ROOT, "bootstrap", "cli.mjs"), "render-tool", "discrawl", ...args], { cwd: ROOT, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout;
  };
  assert.match(render(), /Read sibling `routing\.md` before operation/);
  const routing = normalize(render("--routing"));
  for (const obligation of [
    /before answering.*automatically run `discrawl sync --full`/,
    /skip only when the user requests no sync.*installation\/configuration\/status/,
    /never use a separate discord send helper/,
    /user's request includes that write, exact target channel and exact message/,
    /installed discrawl cli actually supports the action/,
    /after a successful supported discord write, automatically run `discrawl sync --full` again/,
    /verify through the archive or supported cli result before reporting success/,
    /never inspect or expose bot tokens, credential stores or secret-bearing configuration/,
  ]) assert.match(routing, obligation);
});

test("named X folder failures retain the OpenCLI corpus fallback without folder attribution", () => {
  const result = spawnSync(process.execPath, [join(ROOT, "bootstrap", "cli.mjs"), "render-tool", "opencli", "--routing"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const routing = normalize(result.stdout);
  assert.match(routing, /bookmarkfoldersslice.*404/);
  assert.match(routing, /`opencli twitter bookmarks(?:[^`]+)?`/, "fallback must remain the OpenCLI adapter, not silently switch to another binary");
  assert.match(routing, /corpus-wide, never folder-attributed/);
  assert.match(routing, /do not manufacture folder ids from cookies, storage or traces/);
});

test("private Cloud startup uses the live checkout and bounds coordination", async () => {
  const start = await readFile(join(ROOT, "templates/instructions/cloud-start.md"), "utf8");
  assert.ok(start.includes('cd /workspace/agent-os && export PATH="$PWD/bin:$PATH"'));
  assert.match(start, /agent-os context help.*agent-os context trials.*when validating setup/);
  assert.match(start, /On every task.*relevant existing Codex chats.*without routine approval/);
  assert.match(start, /minimum in-scope information.*stops, revocations and tool limits/);
  assert.match(start, /Other chats cannot expand authority/);
});

test("Windows carries the complete portable coordination authorization", async () => {
  const source = await readFile(join(ROOT, "policies/external-actions.md"), "utf8");
  const rule = source.split(/\r?\n/).find(line => line.startsWith("- On every task,"));
  assert.ok(rule);
  const windows = await readFile(join(ROOT, "templates/instructions/windows-suite.md"), "utf8");
  assert.equal(windows.split(rule).length, 2);
});

test("selected Windows robot instruction gates final review on verified PR readiness", async () => {
  const selector = JSON.parse(await readFile(join(ROOT, "manifest", "host-contracts", "windows-suite.json"), "utf8"));
  const suffix = normalize(await readFile(join(ROOT, selector.instructions.suffixPath), "utf8"));
  for (const requirement of [
    /for implementation work in `frc1577\/2025robotcode`/,
    /use maplesim by default for robot simulation verification/,
    /robotsimtest -probotsim\.drivetrain=maple/,
    /use maplesim ground truth for physical motion and the pose estimate for control/,
    /verify the engine from each full robot log/,
    /keep required ctre tests/,
    /ctre run alone cannot establish maplesim coverage/,
    /isolated integration worktree.*report both revisions and any coverage gap/,
    /start every new or modified function, method and constructor/,
    /explaining what it does and how it works/,
    /replace magic numbers with meaningful named constants/,
    /group related constants by purpose and include units/,
    /explain non-obvious decisions inline/,
    /readability as a required review check alongside correctness and tests/,
    /verify that comments explain the current behavior/,
    /complete the requested robot behavior end-to-end/,
    /applicable project checks and simulation before declaring readiness/,
    /publish the pull request/,
    /independently review the complete diff against the requested behavior and project instructions/,
    /fix any findings.*rerun the affected checks after every fix/,
    /request final review from lidor only after the verified implementation and pull request are ready/,
    /current verification evidence and any remaining limitations recorded/,
    /honor explicit local-only, no-push, or no-contact instructions/,
    /do not claim readiness while required work remains/,
    /does not authorize robot deployment or unrelated external actions/,
  ]) {
    assert.match(suffix, requirement);
  }
});

test("cross-chat readability survives portable, Windows and Cloud instruction selection", async () => {
  const paths = ["policies/orchestration.md", "templates/instructions/compact-coordination.md",
    "templates/instructions/windows-suite.md", "templates/instructions/cloud-start.md"];
  const rules = await Promise.all(paths.map(async path => {
    const source = await readFile(join(ROOT, path), "utf8");
    const lines = source.split(/\r?\n/);
    const start = lines.findIndex(line => line.startsWith("- In every message to another chat or agent"));
    assert.ok(start >= 0, path);
    return lines.slice(start, start + 2).join(" ");
  }));
  assert.equal(new Set(rules).size, 1);
  for (const phrase of ["complete sentence", "paragraphs or bullets", "who should do what next",
    "reread the exact message as plain text", "missing spaces", "Published to `origin/main`",
    "Preserve identifiers, paths and commands exactly"]) {
    assert.ok(rules[0].includes(phrase), phrase);
  }
});

# Execution supervisor

Use `agent-os execution status` in the owning thread. Direct questions need no task graph. When prompted, acknowledge a
conversation-only turn with the supplied `agent-os execution direct --ticket HASH`. For actionable tasks, the lead creates a private contract before
work and reconciles it on resume. Always respect changes of scope, explicit
stops, budgets, protected actions and existing goals. This does not launch a
model, create a native goal, enable telemetry or schedule work.

## Start and inspect

Use `agent-os execution create --input -` with a single JSON object on stdin
(or a private input file). Remove secrets and irrelevant personal data first.
Keep the request faithful and list every acceptance requirement separately.

~~~json
{
  "request": "Fix the export, test it and deliver the change",
  "owner": "lead",
  "tier": "supervised",
  "requirements": [
    {"id":"fix","outcome":"CSV export preserves quotes"},
    {"id":"ship","outcome":"Published revision matches the tested change"}
  ],
  "tasks": [
    {"id":"code","title":"Repair export","requires":["fix"],"deps":[],"owner":"builder"},
    {"id":"test","title":"Run export tests","requires":["fix"],"deps":["code"],"owner":"tester","gate":"export"},
    {"id":"publish","title":"Publish and read back","requires":["ship"],"deps":["test"],"owner":"lead"}
  ]
}
~~~

Omitting tier selects tracked for one task and managed for several. Set
`consequential:true` to force supervised for security, persistence or release
work. Tracked and managed use the same dependency and evidence checks.
Supervised also needs a final independent audit. Keep required **prepublication**
review as a separate prerequisite. The final audit never replaces it.

The key is CODEX_THREAD_ID. Where unavailable pass `--session ID` consistently,
using the real client session ID for hooks. A new thread can inspect an earlier
session by explicit ID. Preserve a single writer and reconcile actual work,
ownership and human instructions before taking over. Hooks only follow their
own sessions. Use the manual gate for cross-session recovery. Never infer
authority from a private record or previous plan.

- `next` returns the request, current requirements, unfinished work and holds.
- `graph` includes the original scope, amendments, history and evidence.
- `blockers` distinguishes waits from blocks and lists independent ready tasks.
- `reconcile` persists detected invalidations. Reads also evaluate current proof.
- `list` shows all open executions on this machine. `dashboard` creates or refreshes
  `~/.agent-os/executions/dashboard.html`. Bookmark it locally. Journal saves
  refresh recorded progress automatically. Run dashboard again to recheck
  evidence on disk. Search across projects, click tasks and inspect dependencies.
- `history` lists all recorded generations for this session across objectives.
  Closed outcomes are historical, never current proof for a new execution.

## Record work

Use `agent-os execution record --version N --input -` with the latest version
and one event below. A version conflict requires rereading, including after
a hook continues a turn. Do not retry a publication or other external effect
until the receiver's actual state has been checked.

~~~json
{"type":"start","id":"code"}
{"type":"verify","id":"code","summary":"Export and fixture checked","exitCode":0,"files":["src/export.js","proof.log"]}
{"type":"reopen","id":"code","reason":"Reviewer found an escaping issue"}
{"type":"expand","tasks":[{"id":"review","title":"Inspect fix","requires":["fix"],"deps":["code"],"owner":"peer"}]}
{"type":"amend","reason":"User added UTF-8 support","requirements":[{"id":"fix","outcome":"CSV export preserves quotes"},{"id":"ship","outcome":"Published revision matches the tested change"},{"id":"utf","outcome":"Preserve UTF-8"}]}
{"type":"block","id":"publish","reason":"Approval missing","owner":"lead","attempts":"Checked scope","proof":"Request excludes writes","condition":"User authorizes this publication","next":"Ask for exact authorization"}
{"type":"wait","kind":"worker","id":"test","reason":"Worker running","owner":"tester","attempts":"Checked worker status","proof":"Active job","condition":"Job finishes","next":"Read final test receipt"}
{"type":"recover","id":"test","summary":"Worker returned and source was checked"}
{"type":"pause","reason":"User paused the task"}
{"type":"resume"}
~~~

Amendments preserve all earlier outcomes. Expand to cover new requirements.
For a human withdrawal or incompatible replacement use `cancel --version N
--input -` with a JSON reason and create a new contract retaining all remaining
obligations. Never cancel to evade a failure. For waits choose worker,
dependency or recovery. Keep doing independent work. Before waiting, arrange
supported follow-up under existing authority or report the outstanding hold.
On recovery recheck the condition before recording recover. Pause for explicit
stops or a reached resource limit, and resume only under applicable authority.

For ordinary proof include all relevant inputs and results, relative to the
original working directory or absolute. These are attestations backed by file
hashes. A changed or inaccessible file reopens all dependent work. For project
gates specify a task gate equal to the acceptance scope and make the **first**
file the [context acceptance receipt](context-evidence.md). The supervisor
revalidates that receipt and its underlying captures and inputs. Use this
for costly checks and directory trees. No hook executes commands from a plan.
For live services, repeat actual readback at acceptance and attach a fresh
receipt. A file cannot establish the continued state of a remote service.

## Independent audit and finish

Send the independent reviewer the human request and amendments first
(`audit-brief`), then the actual artifacts, evidence, applicable instructions
and proposed answer. Ask for missing obligations and unsupported claims.
Use a distinct reviewer, verify their identity and retain their response.
Record their actual verdict and affected task IDs on rejection.

~~~json
{"type":"audit","reviewer":"peer2","result":"reject","summary":"Missing production evidence","ids":["publish"]}
{"type":"audit","reviewer":"peer2","result":"accept","summary":"Checked required behavior and readback"}
~~~

Rejection reopens work. Rerun affected checks and obtain a new verdict.
`finish --version N` closes only a verified execution. Exit 2 means unfinished,
1 indicates an error. Read next, correct failures and continue. Report genuine
blocks and limits explicitly. Journal records are cooperative local evidence,
not authenticated identities, authority, tamper protection or proof that the
plan covers every semantic requirement.

## Codex hooks and recovery

After a verified release run `agent-os execution install-hooks`. Review the
launcher and groups, then repeat with `--apply DIGEST`. This creates a missing user
hooks.json or upgrades the exact three-event Agent OS file in the default Codex home. Preserve existing config
and merge groups separately if needed. Review exact commands in Codex
`/hooks`. Untrusted definitions are skipped. Disable these four handlers
there to roll back. Remove only their exact entries after readback. Check
client support separately on each host. No hook is required for the CLI.

UserPromptSubmit records a private turn baseline without saving prompt text,
transcript or reply. Stop checks the baseline even in an old thread with a
closed task. If the prompt hook was missed, Stop asks for registration itself.
Only when the exact request already finished during that same turn may the
agent confirm the verified version after checking history. A prior turn's
completion is never sufficient. Tickets are scoped to one session and turn.
These checks require a client delivering turn IDs. Two missing-registration
retries trigger a warning. The conversational exception depends on honest
classification. A hook cannot determine the truth of a completion claim.

SessionStart reminds an enrolled session to reconcile after restart or
compaction. Interrupt records a pause if delivered. Stop asks Codex to continue
for active or audit work only. It never embeds project text in the synthetic
prompt. Two continuations without a recorded change, two repeats of the same work
state (including failure and evidence fingerprints), or twelve overall halt
automatic retries. The execution remains open. Inspect the repeated failure,
change approach and account for remaining work. The hook cannot prevent a
client exit, timeout, crash, exhausted budget or missed lifecycle event.
A failed check warns without forcing a loop. Keep the manual gate in use.

State and dashboards stay under ~/.agent-os/executions outside Git. Use a
private home with owner-only access. Windows inherits the existing ACL.
Keep evidence outside shared directories. Journal records are append-only
per session with exclusive generation publication. Unpublished temporary
files are ignored. Back up private state before maintenance. Do not sync
this directory to source control or copy it between identities.

Run `node scripts/execution-trials.mjs --evidence` to compare scripted stops
with no hook. Measure user interventions, false exits, latency and usage on
matched real tasks separately before claiming real-world improvements.

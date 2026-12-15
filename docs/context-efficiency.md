# Context efficiency

## Private Codex Cloud environment

For the owner's Agent OS repository, select only its main branch in a private environment with the standard Cloud mount. Use [the startup skill](../templates/instructions/cloud-start.md) only for the owner who granted standing coordination permission. Other users must omit the authorization unless they have independently granted it. The mount is the Cloud checkout, never an owner-machine path. No install script, secrets, new network permissions or global host enrollment are needed.

Apply the skill to the setup chat and save it for future chats. Verify private visibility, repository and branch, published status and a runnable catalog entry. In a fresh shell, follow the startup skill, check that `command -v agent-os` resolves to the checkout's bin directory and verify the checkout revision. Require both context commands to exit zero and both arms of every synthetic case to pass. Check again in a new task when available. Report shell, saved configuration and new-task evidence separately. To roll back, restore the prior startup text and republish. Keep configuration identifiers and receipts private.

## Running the shared adapters

The installed `agent-os context` CLI runs from any project. Start with `project` to discover instruction files and named stack-specific routes. Read applicable instructions in full. Use native service IDs, field lists, limits and cursors when available. For local project data, use `file`, `json`, `git` and `worker` to filter before returning text to the agent. Each view returns its source or selected root, a bounded result and the continuation or narrowing operation where needed. Supply the previous snapshot with `--at` when continuing file and Git pages. Ordinary projects need no generated files.

The [installed command guide](../skills/agent-os/references/context.md) covers exact queries and concurrent restart checkpoints. A repository can declare named workflows in `.agent-context.json`. Keep routes short and use repository-relative references to canonical instructions, inputs and commands. The adapter discovers those records without executing them. Existing and new projects inherit the host default. Non-shell clients can connect a read-only MCP server running `agent-os context serve --root PROJECT` over stdio. Select a trusted project directory at launch. Keep the server scoped to that project rather than registering a machine-wide filesystem root.

The CLI discovers parent and nested project instructions from a Git subdirectory. An MCP caller can pass a relative directory with the project view, and discovery stays inside its configured root. The nearest route manifest supplies the workflow. See the [Agent OS project adapter](../.agent-context.json) and [host compatibility checks](context-hosts.md) for working examples.

## When a project needs a verification workflow

Assess the project's actual checks during implementation. A fast, readable test
command can run directly. Recurring expensive runs, several required gates,
special fixtures or setup, and output that buries failures can justify a shared
entry point. Reuse a suitable workflow already in the repository.

When a new or improved workflow is warranted, use orchestration to give one
available subagent ownership of that outcome. Give the worker the current
commands, required outcomes, writable paths and representative pass/fail checks.
The worker chooses the implementation. The lead integrates and checks the
result through the normal project entry point, or does the work directly when
delegation is unavailable.

Start with the project's existing scripts and CI commands. Use a
`.agent-context.json` verification route when named commands, instructions or
inputs would help agents discover the workflow. For costly or noisy gates,
make compact output a property of the normal project-owned command. Preserve
full logs and the actual exit status, surface actionable failures, and give
the caller an explicit way to see the complete evidence. Test a representative
success and failure through that entry point. Before reusing a result, verify
its source and material inputs. Apply this at the project's verification
commands so ordinary source reads and unrelated tool output stay available.

In Agent OS, `npm test` is the compact entry point and `npm run test:full`
streams the same tests. Both run at most four Node test files concurrently,
retaining Node's lower default on smaller hosts. This bounds each runner's
test-file fan-out; separate runs and processes started within tests can still
overlap, so retain project admission and cleanup checks. The complete file set,
Python stage, logs and exit statuses are unchanged. The verification route
exposes both.

Capture long commands once with a private store. Retrieve exact gate receipts, approved exclusions, first actionable failures, reopening conditions and scoped searches using the [evidence commands](context-evidence.md). Fixture state, authorization, action preconditions and final acceptance continue to belong to the project or registered native action tool. Run `agent-os context trials` to measure serialized requests and responses on the included reproducible tasks. The [evaluation guide](context-evaluation.md) describes matched comparisons, provider counters, rework and latency.

Before promoting a shared default for savings, meet the
[measured promotion requirements](context-evaluation.md#promoting-a-global-default-for-savings).
Run the evaluator and receipt reader when testing a proposed change. Routine
verification gets compact results from its command. Continuous usage
collection requires explicit opt-in.

Hosts using Agent OS setup receive the shared default through their installed instruction file. For an independently configured Claude Code profile, `setup` or `update` can add the single user-level rule with `--claude-context-rule`. Preview its exact path and contents before applying the selected plan. A Codex-only contract retains its separate host scope. The [optional native hooks](context-hooks.md) describe supported event shapes and private opt-in usage records. Keep cacheable prefixes stable across turns and isolate volatile task data in requests or explicit checkpoints. Preserve selected permissions, routing rules and required checks on every host.

Keep the evidence needed for correct decisions while reducing irrelevant
model-visible history. This workflow changes presentation and instruction
loading, not execution permissions, acceptance checks, model availability,
task budgets, or source-of-truth rules.

## Tool results and worker status

Filter individual results before printing them to the model. Use selected
fields, file ranges, search matches and actionable failures. Preserve the real
process exit status; a successful filter is not proof that the command passed.
Keep complete evidence in its original system or an explicit task artifact.
Read full skill instructions and requested full/verbatim content. Widen a
bounded view when decisive evidence, attribution, errors or uncertainty require
it. Never infer acceptance from a compact status report.

`skills/orchestration/scripts/worker-status.mjs` accepts a saved Codex App
`read_thread` response, either direct JSON or an MCP content wrapper:

```sh
node skills/orchestration/scripts/worker-status.mjs task-response.json
node skills/orchestration/scripts/worker-status.mjs --max-chars 6000 --max-messages 3 - < task-response.json
```

Its pure `workerStatus(result, options)` export supports projection within a
JavaScript execution layer before output enters the model-visible transcript.
The default bound is 6,000 UTF-16 code units for compact serialized JSON plus
one newline. It retains exact thread/host identities and paging cursors,
reported statuses, aggregate failures and omission counts. It omits raw tool
arguments, outputs and reasoning. When mandatory metadata cannot fit it fails
instead of clipping identifiers. This is post-read projection: the connector
still allocates/transmits the original response, and input JSON is read fully.
It is neither a byte/token bound nor a source-side usage guarantee.

Current initial and older-item continuation envelopes are supported, including
MCP wrappers. `threads[].itemPages` retains exact per-turn cursors independently
of `threads[].page.nextCursor`. Counts are for provided items only; `coverage`
marks uninspected history and unknown legacy pagination. A terminal older item
page does not include the newer items. The helper does not accumulate calls;
duplicate/overlapping item pages within one projection fail. For a known target,
use export options `expectedThreadId`/`expectedTurnId` or CLI options
`--thread-id ID --turn-id ID`; `agent-os context worker` accepts the same CLI
identity options for saved responses. The `--after` digest there detects changes
to the saved file, not native pagination or freshness of the original query.

To inspect another failed item in the saved response, use the returned
`status.nextFailureOffset` and `cursor` together. For example, if the next
offset is 1, run `agent-os context worker --path task-response.json --failure-offset 1 --at CURSOR`.
The query and MCP `project_view` equivalents are numeric `failureOffset` and
string `at`. Without `at`, the offset applies to whatever file is present.
Restart at zero if the file changes. Stop at a null or absent next offset.
Use `--after` separately to poll for changes.

Use supported notifications and cursor-aware waits for changed status. Codex
App `read_thread` has separate older-turn and older-item paging cursors.
`itemLimit` (1–100) bounds items per requested turn; `maxOutputCharsPerItem`
bounds selected text per item. Neither guarantees total response bytes. Inspect actual source, diffs, check
results and unresolved findings before accepting or integrating work.

## Instruction routing

Global rules keep activation, authority and completion invariants. Detailed
coordination and communication belong in routed references in the existing
orchestration package. The entrypoint follows the host's activation policy:
profiles requiring every `/goal` retain that behavior, while source profiles
that do not require it retain theirs. Configured model restrictions likewise
remain authoritative. A package update does not authorize deploying a different
global profile or reconciling unrelated source/live drift.
The portable [compact coordination template](../templates/instructions/compact-coordination.md)
mirrors the owner-selected global communication and orchestration sections. It
keeps that profile's every-goal activation and adaptive Astra/Sol routing without a preferred model; do not
apply it to a host with different chosen activation or model policy. It is an
explicit scoped replacement, not a wholesale deployment of current source
profiles. The remainder of the owner's global file is preserved.

The coordination, communication, context-efficiency and implementation
references and status script are declared `requiredFiles` in the skill
manifest. Setup packages them, and the twin audit compares their installed
contents. A missing routed file is a failure, not an optional omission.

Standalone verification and read-only review do not activate `trunk-finish` or
create finish metadata. Explicit finish actions and a host's existing standing
completion rule remain subject to authority, scope, review and publication
requirements. Explicit draft, PR-only, local-only and no-push limits control.

## Validation and measurement

Delegation owns outcomes rather than scripts for workers to follow. The existing
orchestration entrypoint and references carry six related decisions: useful
outcome-based staffing; explicit mutable ownership, interfaces and dependencies;
sufficient fresh context separating facts, hypotheses and relevant failures;
event-driven communication; exact evidence handoffs that distinguish ready for
integration from accepted; and empirical model/effort routing within host limits.
The owner template retains every-goal activation, adaptive Astra/Sol routing without a preferred model, the
five-hour target, authority and independent final acceptance. No worker-count
target, new skill entry or mandatory task form is introduced.

Run the helper tests and package/twin tests, then the repository's required
validation, full tests and diff check. Exercise verification-only, policy-triggered
small goals, constrained finish requests, failed workers, oversized histories,
and handoffs needing full evidence. Keep required security and completion gates.

Representative trials should include a dependent producer/consumer interface,
overlapping proposed writes, a misleading hypothesis plus an actual failed
attempt, a blocked worker needing another owner's action, and a locally passing
candidate whose integrated acceptance fails. Check the resulting dispatch,
coordination and acceptance decisions, not whether an agent repeats particular
headings. For model/effort trials, keep the state and acceptance criteria fixed,
include all workers and lead integration, and preserve capable independent
review. A small sample supports a local finding, not a universal routing claim.

Report instruction words/characters and serialized-result characters as text
measurements. Do not call them measured token or subscription savings. For a
behavioral comparison, hold starting state and acceptance criteria fixed; count
all worker usage, cached/uncached input, output (including its reasoning subset),
calls, latency, failures and rework. Local evidence may contain private state
and absolute paths; keep it outside the portable repository.

A full owner audit may expose unrelated pre-existing drift. Run it against the
declared live sources and report failures honestly, alongside exact verification
of the changed assets. Do not deploy unrelated global policies, invent inventory
exclusions, or weaken checks to make that audit green.

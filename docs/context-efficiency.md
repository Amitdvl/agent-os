# Context efficiency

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

Use supported notifications and cursor-aware waits for changed status. Codex
App `read_thread` has an older-turn paging cursor; its `turnLimit` and per-item
limits do not bound a large single turn. Inspect actual source, diffs, check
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
keeps that profile's every-goal activation and Sol/Terra restrictions; do not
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
The owner template retains every-goal activation, Sol/Terra restrictions, the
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

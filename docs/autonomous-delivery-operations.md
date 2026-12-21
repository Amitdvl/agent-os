# Autonomous Delivery operating relationships

Autonomous Delivery 2 separates the complete product outcome, persistent domain
goals, host observations, incoming requests, and integration relationships from
the existing worker batch ledger. A finished batch or idle turn never finishes a
domain. The integration owner handles cross-domain decisions and whole-result
acceptance. Domain owners choose useful authorized work, correct it, verify it,
obtain independent review, and coordinate directly with affected peers.

This module records explicit evidence. It never creates chats, starts a turn,
sets or resumes a native goal, sends a message, executes verification commands,
or enforces a host's staffing limit. Existing orchestration, goal-prompt, and
goal-supervisor skills remain the contracts for supported host actions. A
capability record supplied through this interface is reported evidence, not
independently measured native telemetry or authentication.

## Setup and safe configuration changes

Run commands through the active Agent OS release:

```text
agent-os templates operations setup --project ABS_PROJECT --input ABS_CONFIG
agent-os templates operations setup --project ABS_PROJECT --input ABS_CONFIG --apply --plan-digest PREVIEW_HASH
agent-os templates operations validate --project ABS_PROJECT
agent-os templates operations bootstrap --project ABS_PROJECT
agent-os templates operations health --project ABS_PROJECT
```

Setup previews the exact configuration hash, project, target path, roles and
ceiling. Applying requires that digest and an absent `.agent-os/delivery.json`.
The configuration belongs to the project and should be reviewed and committed.
Bootstrap only describes the roles and existing assignments. It dispatches
nothing. Examples are in the versioned template package; replace their product,
verification, model and authority choices with the actual project contract.

Use the supported amendment path when approved scope or staffing changes:

```text
agent-os templates operations amend-config --project ABS_PROJECT --input ABS_COMPLETE_CONFIG --authority ABS_HUMAN_AUTHORITY_FILE --by lead
agent-os templates operations amend-config --project ABS_PROJECT --input ABS_COMPLETE_CONFIG --authority ABS_HUMAN_AUTHORITY_FILE --by lead --apply --plan-digest PREVIEW_HASH
agent-os templates operations rollback-config --project ABS_PROJECT --id CONFIG_RECEIPT_ID --authority ABS_HUMAN_AUTHORITY_FILE --by lead
agent-os templates operations rollback-config --project ABS_PROJECT --id CONFIG_RECEIPT_ID --authority ABS_HUMAN_AUTHORITY_FILE --by lead --apply --plan-digest PREVIEW_HASH
```

The established integration owner must supply actual scope-authority evidence.
Preview binds its hash, current configuration and private state, and proposed
state. Additive amendments preserve requests, pauses, stops, observations and
history. Existing role IDs, role kinds, domain ownership, criterion IDs, command
IDs and oversight ownership cannot be removed or reassigned. New domains create
project metadata only. Changing the ceiling or model policy grants no native
access. Any semantic configuration change returns previously complete logical
objectives to active and invalidates older acceptance; pauses and stops remain.
Removing or transferring established ownership needs a separately reviewed
custody migration rather than editing the JSON behind this tool.

Private before/after backups and started/applied/recovery-required receipts are
kept for configuration transactions. Rollback accepts only the known before or
after hashes; it refuses unknown later operating changes instead of losing
them. An interrupted transaction can be reconciled by its receipt and exact
rollback preview. Rollback retains the audit history and restores the recorded
relationships; it never reverses a real native host action. A stale lock is held
for owner reconciliation and is never silently deleted.

## Configuration schema

The entire configuration is strict JSON. Unknown fields, unsafe paths, duplicate
identities and unknown references refuse before a write. `schemaVersion` is 1.
The following shape uses descriptive placeholders:

```json
{
  "schemaVersion": 1,
  "charter": {
    "objective": "Complete useful product outcome",
    "beneficiary": "Who benefits",
    "journey": "The complete normal user journey",
    "nonGoals": ["Explicit exclusions"],
    "specification": "docs/product-spec.md",
    "acceptanceOwner": "lead",
    "finalAudit": "final-audit",
    "acceptance": [
      {"id":"behavior","description":"Affected behavior and faults","scope":"focused","independent":false,"verification":["check"]},
      {"id":"final-audit","description":"Independent whole journey","scope":"final","independent":true,"verification":["browser-protocol"]}
    ]
  },
  "team": {
    "ceiling": 9,
    "integrationOwner": "lead",
    "testingOwner": "reviewer",
    "reviewOwner": "reviewer",
    "roles": [
      {"id":"lead","kind":"integrator","domains":[],"continuing":true,"nativeGoalRequired":true,"model":{"name":"project-selected","effort":"high"},"authority":[]},
      {"id":"maker","kind":"domain","domains":["product"],"continuing":true,"nativeGoalRequired":true,"model":{"name":"project-selected","effort":"high"},"authority":[]},
      {"id":"reviewer","kind":"reviewer","domains":[],"continuing":true,"nativeGoalRequired":true,"model":{"name":"project-selected","effort":"high"},"authority":[]}
    ]
  },
  "domains": [
    {"id":"product","objective":"Complete the persistent domain outcome","owner":"maker","acceptance":["behavior"],"sources":["docs/product-spec.md"]}
  ],
  "skills": [
    {"id":"orchestration","reference":"skills/orchestration/SKILL.md","revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}
  ],
  "ledger": {"kind":"worker-flow","entrypoint":"scripts/worker.py"},
  "verification": [
    {"id":"check","method":"command","argv":["npm","test"],"scope":"combined","materials":["docs/product-spec.md"],"environment":[],"skipPolicy":"No required skips"},
    {"id":"browser-protocol","method":"manual","argv":["npm","start"],"protocol":"docs/product-spec.md#browser-acceptance","scope":"final","materials":["docs/product-spec.md"],"environment":[],"skipPolicy":"No required skips"}
  ]
}
```

Role kinds are `integrator`, `domain`, `reviewer`, or `specialist`. A role can own
several domains. The roster may truthfully include ten persistent delegated
identities when the authorized ceiling is nine. This does not declare ten active
engineering allocations or fix an excess by altering goals. Health separately
reports configured identities, confirmed allocations, observed contexts,
running turns, native goals, and reported host capacity. Record existing
assignments as `unknown` until a current allocation census is available.

Role authority is explicit. An owner can update its own records, the configured
integration owner can coordinate them, and another role needs the literal type
name in its authority array. Dispatch intent additionally requires literal
`dispatch` authority. These markers express an existing human grant; adding a
marker does not acquire host permission. Testing/review owners must be real
independent roles to satisfy an independent gate. A single-owner configuration
is useful but cannot manufacture independent final acceptance.

Skill references are Agent OS repository-relative paths. Their SHA-256 is over
UTF-8 text normalized from CRLF or CR to LF; Windows and macOS checkout line
endings therefore agree. `revision` records the tested shared contract revision.
Health rehashes the actual installed contract, showing missing or changed
contracts. It does not prove the review behind a declared revision or copy the
skill into the project. Binary runtime, material and evidence hashes stay raw.

Verification methods default to `command`, which requires nonempty literal
`argv`. `manual` requires a project-relative protocol reference, optionally with
an anchor, and may have empty `argv` or an honest startup command. Startup is
not manual acceptance. Include the actual protocol documents in `materials`.
The same command can serve several criterion scopes when its evidence actually
establishes each scope. Environment requirements name only nonsecret variables;
their value is represented by a hash, never printed. A declared identity must
actually be present; absence cannot earn acceptance. No command or
protocol executes through this journal.

## Typed records and transitions

Every record input is JSON with `id`, `owner`, and a new explanatory `note`.
Evidence is an array of `{file: ABS_REGULAR_FILE, sha256: RAW_SHA256, kind: KIND}`.
The engine checks the file and hashes it; it does not publish its content.
Kinds are `behavior`, `test`, `source`, `integration`, `review`, `custody`,
`negative-search`, `scope`, `host-readback`, or `communication`.

```text
agent-os templates operations record --project ABS_PROJECT --type request --input ABS_JSON --by maker
agent-os templates operations record --project ABS_PROJECT --type request --input ABS_JSON --by maker --apply
agent-os templates operations transition --project ABS_PROJECT --type request --id REQUEST_ID --input ABS_PATCH_JSON --by maker --apply
agent-os templates operations show --project ABS_PROJECT --type request --id REQUEST_ID
agent-os templates operations history --project ABS_PROJECT --type request --id REQUEST_ID
```

Without `--apply`, records and transitions only preview validation. Transitions
preserve record identity and owner. They accept partial fields with a new note.
Both dependency predecessor lists and goal ancestry must remain acyclic.
Verification results keep their original objective, criterion and command.
Requests keep their original objective, sender and description; use explicit
supersession for a changed ask. Dependencies keep their original objective,
description, producer and consumer. Native goal records keep the same objective,
host and native identity. A transition cannot move a failure, outstanding ask,
dependency or known pause to an unrelated scope. Record a new linked outcome
where a genuinely different identity is required and retain the original record.

| Type | Required relationships and states |
| --- | --- |
| `objective` | Additional goals are linked `milestone` records: `parent`, `text`, nonempty `acceptance` criterion IDs, `scope`, and `status` active/blocked/paused/stopped. Project and domain goals come from configuration. A block needs `dependency`, `alternativeAudit`, and evidence. A human pause/stop needs `cause: human`, `authorityReference`, and scope evidence. |
| `capability` | `host`, `operations` map, `observedAt`, `validForSeconds`, `provenance`, `tool`, `toolRevision`, evidence; optional nonnegative `capacity`. Operation values are supported/unsupported/unknown. Registered names are thread.create/thread.read, goal.create/goal.read/goal.update/goal.resume, message.send, and wait. |
| `assignment` | `objective`, `role` equal to owner, `domains`, `status` unknown/allocated/released/blocked/complete; optional host, identity, batch, next. It represents allocation, not a goal or active turn. |
| `turn` | Existing `assignment`, `status` running/idle/completed/failed/unknown, host, identity, observation fields, evidence. It reports a host turn only. |
| `native-goal` | `objective`, host, identity, `status` active/paused/blocked/completed/unknown, capability, observation fields, evidence; optional budget. Known state requires fresh supported goal.read. Unknown can honestly retain unsupported/missing read capability. |
| `request` | `objective`, configured `from`, actual `description`, `status` accepted/deferred/fulfilled/rejected/superseded, dependencies. Deferral requires dependencies and `next`. Optional `nextActor` and `decisionOwner` route direct peer work or actual integration decisions. Terminal dispositions require actual outcome and evidence. Supersession names an open same-owner replacement. |
| `dependency` | objective, description, producer, consumer, next, `status` open/blocked/resolved, `dependsOn` IDs. Resolved requires actual outcome and evidence. |
| `handoff` | objective, actual batch ID, frozen revision, receiver, `status` submitted/correction/integrated/accepted. Correction needs receiver and correction evidence. Integration needs integration owner, actual landed commit, affected consumers, and integration evidence. Accepted additionally needs review evidence. |
| `custody` | objective, kind checkout/service/profile/artifact, private reference, status owned/transferred/retained/retired, reason. Transfer needs receiver and evidence. Retirement requires custody evidence and all inspection flags untracked/ignored/evidence/processes/unsaved true. This records disposal evidence, never deletes the target. |
| `search` | objective, question, corpus, revision, method, `outcome: negative`, reopenWhen, hypothesis, negative-search evidence. Reuse an unchanged question/corpus/revision/hypothesis record rather than launching the same failed search again. |
| `dispatch` | role equal owner, objective, operation thread.create/goal.create/message.send, fresh capability, `status: intent`. Goal creation additionally requires immutable `context` naming that role's verified existing chat. The caller then invokes the separately supported host tool. Transition to succeeded needs actual identity and host-readback evidence; unknown needs a result explanation. Not-created needs independent reconciliation and readback evidence before a fresh intent may exist. |
| `acceptance` | objective, criterion, command, status passed/failed/unrun, skips array. An actual result needs outcome, evidence, runtime identity, and integer exit matching passed=0/failed=nonzero. For manual protocols, exit represents the recorded protocol verdict, not a fabricated startup/process exit, and passed requires behavior or review evidence. |

Observation timestamps are UTC strings ending in Z. Freshness intervals are
positive seconds, at most one week. Provenance is host-tool, worker-report, or
independent-tool. Stale observations remain visible but cannot authorize a new
host action. Refresh through the supported host interface; changing a label is
not a host readback. Unknown native goals are not silently called active.

Dispatch records prevent duplicate creation after a lost result. An unresolved
intent or unknown result blocks either creation operation for the same persistent
role across objectives. A succeeded thread.create permits one initial goal.create
only when its immutable context matches that returned chat identity. A known
same-role assignment identity with a fresh matching supported-tool turn readback
and retained host-readback evidence can likewise receive an initial goal without
creating another owner. The new capability, original creation or assignment, and
context readback must identify the same host. Identity declarations alone and
coincidentally equal identifiers on different hosts do not establish a context.
Wrong contexts refuse,
and a succeeded same operation cannot be repeated by changing the objective.
A known chat or successful goal also blocks replacement thread creation.
Resolved identities must be reused. There is no automatic retired-owner
replacement protocol in this version; explicit independent custody and authority
reconciliation remains necessary outside a new journaled creation. Message.send
duplicates remain scoped to role/objective/operation. A not-created reconciliation requires
an actor independent from the dispatched owner. The configured ceiling and
fresh reported host capacity constrain new journaled intents. Neither check
constitutes host-side enforcement or authority to invoke an unavailable tool.

A stopped or paused logical ancestor blocks child continuation. A known native
pause is retained as an explicit private hold even when later observations are
unknown or stale. A new related dispatch cannot replace a paused context to
evade it. To reconcile an actual native resumption, transition the same native
goal with a new `resumeAuthorityReference`, explicit current `observedAt`, new
scope evidence, new host-readback evidence, and supported fresh active readback,
as the integration owner or, for a non-project objective, its recorded domain
owner who also owns that native goal record. An observer cannot clear another
owner's pause hold. The tool never invokes native resume itself. Logical
non-project goal resumption or scope amendment may likewise be recorded by its
owner with new human authority and scope evidence; project-wide resumption stays
with the integration owner. Old stop evidence cannot be replayed, and an active
child still cannot dispatch through a stopped or paused project ancestor.
Already dispatched results may still be
reconciled after a stop without starting new work.

## Requests, receiving work and whole-result completion

A reply in the same chat is not request fulfillment. Fulfillment requires
actual behavioral/source/test outcome evidence and all dependencies resolved.
Linked acceptance must be passed, current, for the same objective, and retain
its hashed evidence. A linked handoff must be integrated/accepted for that
objective with actual outcome evidence and a current authoritative ledger
readback. Descriptive evidence kinds are cooperative assertions, not automatic
semantic proof that an arbitrary source file fulfills an arbitrary request;
the owner and independent peer still review that actual outcome scope.

The existing common-Git `worker-flow/work.sqlite` remains the batch authority.
Handoff recording uses fixed read-only SQLite queries through Python, without
executing a project-supplied script or creating a missing ledger. Batch owner,
frozen head, stage, landed commit ancestry and existing proof hashes must agree.
Missing Python/ledger/batch/source or changed evidence refuses linkage. Health
and fulfillment recheck these references. The journal stores relationships and
readbacks, not an alternate set of canonical batch states. A handoff receipt is
not whole-product acceptance.

### Receiving in a linked checkout

Keep the same operations project and batch ledger. If integration occurs
in another registered worktree, the integration owner can include this field
in an integrated or accepted handoff input alongside the existing landed
commit, affected consumers and hashed evidence.

```json
{
  "receiving": {
    "checkout": "/absolute/path/to/integration",
    "ref": "refs/heads/integration",
    "revision": "0123456789abcdef0123456789abcdef01234567"
  }
}
```

Use the checkout root, full symbolic HEAD and exact current commit from the
reviewed integration checkout. Preview first. Apply rechecks the same inputs
under the journal lock. Both require the same Git common directory, registered
branch and tip, and the ledger's landed commit in that tip's history. Omission
keeps the original project HEAD check. A clone or detached checkout cannot
substitute for a named linked branch. Supply the new reviewed tip on a later
transition if the branch advanced. Health accepts descendant advances and
flags unavailable or changed branches, lost ancestry and changed proofs.
Keep the original journal entry when a check fails. Never repeat a completed
integration solely to reconcile a handoff.
After a canonical batch return, the receiver records the correction with
fresh evidence. The old checkout and landing remain in history. Resubmit
the corrected frozen revision and bind its own landing at integration.

Routine accepted, deferred and fulfilled request transitions never send a Root
notification. Health derives the next actor from shared records. Only an
explicit integration decision owner yields the integration-decision route;
ordinary work stays with its owner or direct peer. No acknowledgement-only turn
or message is generated by this module.

```text
agent-os templates operations complete --project ABS_PROJECT --id domain-product --by maker
agent-os templates operations complete --project ABS_PROJECT --id project --by lead --apply
```

Completion checks every required criterion/verification pair, independently
attributed review where required, complete child goals, resolved dependencies,
and no outstanding actionable requests. The project must include its independent
final whole-result audit. A regular objective transition cannot mark completion.
Domain and milestone owners may complete their own non-project objectives after
these same checks pass. Whole-project completion remains restricted to the
configured acceptance owner or integration owner; a domain owner cannot close it.
Accepted verification must bind a clean committed Git cut, command/protocol
configuration, declared material hashes, environment hashes, runtime, original
result and retained evidence. New/untracked source, source commits, changed
materials or changed evidence invalidate reuse. Required skipped cases cannot
receive passed acceptance, regardless of a free-text skip justification.
Every acceptance also binds the entire configuration hash. For each objective,
criterion and command, only the latest engine-sequenced result is authoritative:
a later failure or unrun result overrides an older green even on identical
source. Completing a parent recursively rechecks its completed children against
current requirements and evidence. Health flags historically complete objectives
whose current acceptance is no longer established; it never hides the failure.
The `acceptance` health view reports each required gate's latest result and
currentness. Failed results yield `acceptance-failed`; changed source, contracts
or artifacts yield `acceptance-stale`; absent results or unestablished inputs,
including dirty source, yield `acceptance-unverified` with unknown currentness.
Health preserves historical objective status while exposing these limitations.

Private state is one locked journal under the existing common-Git Agent OS
template project area: `operations/journal.json`. It contains links to private
evidence and supported host identities, so it is never a portable template
artifact. Project configuration contains portable policy only. Paths refuse
symlinks, traversal and redirected ancestors. Writes use atomic replacement,
revision checks, explicit configuration backups, and readback. Existing batch
data, live resource reservations, host goals, explicit human stops and unrelated
project files are preserved.

## Batch handoffs without waking the integrator

Run `agent-os templates operations inbox --project ABS_PROJECT --by ROLE`
on resumption or a supported wakeup. Add `--since N` with the last fully
reviewed journal revision for this project and role. Omit it if uncertain.
This read-only view groups request, dependency and handoff changes by record.
Inspect every sequence through `history --type TYPE --id ID` on the same
project. The current row can have a different receiver or a later result.
Check current authority, holds and evidence before acting. Keep unresolved
work in status and the original batch ledger. No cursor is stored for you.

An open request goes to its owner, explicit decision owner and next actor
(falling back to next). A final disposition returns to the requester and
owner. Direct submitted work to the actual receiver. Corrections go back to
the owner. Route urgent failures immediately through a supported channel.
This view never sends messages, verifies receipt, assigns capacity or replaces
a live stop. Use one parent relay if direct delivery is unsupported and the
recipient cannot consume the shared record. Check delivery before resending.

A changed record is also visible to its immediately preceding receivers, so
reassignment and closure can retire stale local obligations. Read current
responsibility before acting on an older transition. The 2.1.0 handbook changes
a declared semantic source. Existing adopters require an independently reviewed
explicit update preview and its exact digest. Automatic sync holds that update.
All existing owner holds still apply.

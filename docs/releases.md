# Agent OS releases

GitHub `main` is the shared source of truth. Use a topic worktree for development.
Use a clean detached checkout per deployed revision. Keep the previous good
checkout until recovery has been verified. Keep personal settings, credentials,
and installation evidence on the host.

## Identify every configured environment

Windows, macOS and private Codex Cloud are required for the owner rollout.
Before rollout, reconcile enrolled machines, connected Codex hosts and all
pages of the saved Cloud environment catalog. Match the owner repository and
branch. Deduplicate repeated entries by configuration ID. A generic default
environment or an unrelated checkout does not authorize a new installation.
Keep IDs and settings private. Record unreachable targets as pending.

For the existing private Agent OS Cloud environment, follow the
[Cloud startup checks](context-efficiency.md#private-codex-cloud-environment).
After both hosted checks pass, compare the saved Start skill with the verified
template. Publish any required update within the existing scope and read it
back. Verify the checkout and startup behavior separately. A passing CI job or
a fresh checkout alone cannot establish which instructions a new chat loads.
Keep repository mounts separate from machine installs and their ledgers.

Before declaring completion, run
`node scripts/rollout-check.mjs FULL_SHA PRIVATE_JSON` with the verified main
revision and [private rollout evidence](rollout-evidence.md). Resolve gaps
and retry. A failed check leaves the release incomplete. Do not bypass a
machine hold or expand enrollment to satisfy the check.

## Unattended private Cloud publication

When an owner has enrolled and live-qualified the
[dedicated Cloud publisher](../scripts/cloud-publication/unattended/README.md),
use that existing single writer for routine releases. During the normal
independent source review, the designated reviewer supplies the exact accepted
revision/tree packet and original review reference. The native publisher consumes
that packet; it cannot approve its own release. It also verifies current owner
main, the pinned workflow and both exact hosted jobs before doing any Cloud work.

The native Windows job uses the owner's existing signed-in browser. Programs
stage the clean descendant, reconcile the full Start, apply a declared Start
change and use the dedicated setup's single snapshot Save. Bounded automated
Cloud turns provide original primary observations and one untouched restoration.
The parent agent does not navigate or click through each routine publication.
An unchanged verified release starts no model turn. Browser downtime or missing
review/CI inputs waits without a new publication. Authentication or unknown
identity/settings changes retain an actionable exception.

Read the enrolled publisher's journal from its clean pinned source:

~~~sh
node scripts/cloud-publication/unattended/cli.mjs status /absolute/private/config.json
~~~

The native scheduler normally runs the lifecycle. The following write-capable
operation requests an immediate authorized check and may stage, apply Start and
publish after its admission gates pass:

~~~sh
node scripts/cloud-publication/unattended/cli.mjs run /absolute/private/config.json
~~~

Keep native scheduling, configuration, review packets and complete evidence
private. Windows and macOS machine updaters retain their own reviewed supervisor
and scope; do not create a second Cloud writer on another host. Preserve every
adopter hold and include all configured targets in the final fleet check.

If an attempt is pending or a Save is uncertain, inspect its journal and original
product state before taking another action. Never clear the marker, retry Save,
or publish manually alongside it. A success toast or advanced configuration
version cannot establish the restored filesystem. Require the new publication,
full Start, pristine untouched source and measured startup arms in the retained
receipts, then run the fleet checker above.

Before this publisher is installed and live-qualified, retain the reviewed
dedicated setup procedure. Any exception recovery belongs to the publication
owner and must preserve its separate attempt attribution. The historical ordinary
Update route and its failed attempts are not qualified by this successor.

## Publish and stage

1. Fetch `origin/main` and compare both sides of any divergence. Save unique
   commits to a local ref and preserve uncommitted work before reconciling.
   Compare behavior and patch equivalence. Put shared changes on a topic
   branch and host differences in a tracked host contract or overlay. Avoid
   replaying equivalent commits and keep private overrides outside tracked files.
2. Run validation, the full suite, and the changed-surface tests. Publish the
   intended changes to GitHub `main` through its required review and CI route.
   Wait for both jobs of **Windows and macOS portable checks** to pass for
   the exact pushed commit. A passing job for a different SHA is insufficient.
3. Fetch and stage that exact SHA on each enrolled machine. For example, from the
   development checkout, run `git worktree add --detach <release-dir> <full-sha>`
   with a new directory under the private Agent OS release source directory.
   Leave live links pointing to their previous release during staging.
4. From the candidate, run
   `node bootstrap/cli.mjs release --revision <full-sha> --json`.
   On a Windows owner-contract installation, pass
   `--host-contract manifest/host-contracts/windows-suite.json` to both preview
   and apply so the selected scope is explicit and reviewed. Pass
   `--verification-url <hosted-run-url>` to bind the reviewed CI link to the
   plan and to the eventual host receipt.

## Resolve drift

### Windows standing instructions

Check the active release report before changing a standing rule. An agent that
appends to the live Windows instructions changes the whole-file hash tracked by
the owner contract. The updater then holds even if a later commit contains the
same sentence. A separate ownership preview from the new checkout also expects
the launcher to point there already.

Leave the live file alone. Use a dedicated topic worktree and edit the owning
source in `templates/instructions/windows-suite.md` or
`templates/instructions/windows-owner-suffix.md`. Verify the changed render in
an isolated home. Publish, check both CI jobs and stage a detached release.
Inspect the ordinary release preview. Apply only the reviewed digest, then
verify the receipt, host audit and enrollment. Do not record a second live
edit to mirror the source.

### Manual recovery for matching instructions

If a previous direct edit already matches the reviewed Windows candidate,
preserve the original and compare the complete file with the intended render.
Use the candidate CLI and the explicit
`--host-contract manifest/host-contracts/windows-suite.json` on the manual
release preview. Add `--adopt-matching-instructions` only for a previously
owned file that the ordinary plan flags as drifted. Require the operation
`adopt-matching-instructions` on `codex:instructions`, no other conflicts or
retained drift, and approval of all operations. Repeat the same arguments
with `--apply --plan-digest <reviewed-digest>`. The file stays in place.
The release records the matching hash and handles any launcher switch last.
Check the release report, twin audit and updater as for any manual release.

This option refuses any byte difference, missing ownership, indirect link,
different contract, mixed ownership override or supervised invocation. Preserve
unresolved edits for review. Never copy a private appendix into source or
modify a ledger or launcher to force a match.

### Other cases

For a known managed link, release can move the exact ledger-recorded target
to the corresponding candidate source. Unknown live links and edited files
conflict. Compare the previous release, the live artifact, and the candidate.
If the edit is intentional, preserve it and publish its portable part. If the
edit is stale, reconcile or restore only the specific reviewed artifact. Use
`--adopt-existing` for exact matches. For a reviewed legacy instruction-block
replacement, add `--accept-instruction-drift` to both preview and apply. This is
limited to explicitly owned, well-formed managed blocks. On the legacy Mac,
`--consolidate-context-overlay` also removes the marked context block once its
shared rules are in the candidate. Both choices are bound to the plan digest.
Preserve and inspect the rest of the instruction file. A release also refuses
drift in retained entries. If a target is outside the selected contract and
should be managed by its owner, use `--handoff-unselected <id1,id2>`. This only
accepts exact unselected ledger IDs, preserves the files, and records the
previous ownership in release history. Do not use a handoff to waive drift
on targets still selected by the contract.

## Promote and verify

The owner has granted standing authority to ship verified main to all configured Agent OS installations. The agent reviews each plan against the enrolled scope, runs independent release checks and handles routine retries without human sign-off. Preserve local restrictions and recovery state. New hosts, expanded authority, unresolved conflicts and authentication still require resolution. Record pending hosts until live readback succeeds. On each reconnect, resume with the latest verified main.

For an authorized rollout, append `--apply --plan-digest <preview-digest>` to
the very same preview command. A changed target or ledger invalidates approval.
The installer uses the lifecycle lock, saves its inputs and old file contents,
records the targeted changes, applies the plan, and verifies the result. It
changes the launcher last. Read back the commit and live outputs using
`node scripts/release-report.mjs --checkout <clean-checkout>`. Run the
configured platform twin audit as well.

Record the GitHub commit and hosted check URL, each environment’s result, and the
local receipt names. Reports and receipts complement each other. GitHub tracks
authored changes. A host's `~/.agent-os/releases/` and `~/.agent-os/backups/`
track the exact revision, selected target hashes, prior link literals, previous
release, and outcome. Keep raw artifacts local.

## Recover and keep current

After successful host readback, run agent-os templates sync-enrolled --apply
and inspect every adopted-project outcome. Enrollment paths stay host-local.
Compatible updates retain their existing scope, overrides, backups and tests.
Held, offline or inaccessible projects remain pending and retry on the next
eligible session or maintenance pass. Publication or a host release receipt
does not establish that an adopted project was updated or verified.

When a promotion fails, stop further promotion and inspect the receipt and
recorded backup directory. A started or failed receipt is evidence of an attempt.
Check the current launcher and targets before retrying. Restore only paths
whose current bytes or link literal match the expected in-progress state,
using the recorded original data. If a third value is present, report the exact
target and preserve it for review. Retain all receipts even after recovery.

For a completed release that needs a rollback, preview and explicitly promote
the retained previous verified checkout. A rollback uses the same approval and
readback, and earns a new receipt. If that checkout predates the release command,
use the recorded backups and link literals for a reviewed restore. The original
legacy cutover record remains available for history after release takes over.
Use release recovery for subsequent changes.

## Optional per-user automatic updates

Use the [standing maintenance procedure](maintenance.md). Preview every rollout and verify scope automatically. Enrollment authorizes
the pinned supervisor once. Each machine checks the same public main independently.
No private state is published. There is no fleet-wide health signal. An offline
host stays on its last verified release until it reconnects.

Use Node 22.13+ or 24 with node, git and gh available to the scheduler.
After the first reviewed release, from the active clean detached checkout run
`node scripts/promotion/poll.mjs enroll --verified-main` (on macOS append the exact local twin
audit arguments). Review the local approved target set. Then run the appropriate
scripts/promotion/install-windows.ps1 or install-mac.sh once. These register the
current user's Agent OS Update task or local.agent-os.update LaunchAgent. The
scheduled entry point stays pinned when the live CLI moves. Keep the supervisor
checkout and previous releases. Check with `node scripts/promotion/poll.mjs check`.
Run `node scripts/promotion/poll.mjs poll` for an immediate check.

The owner account is trusted to publish routine Markdown edits, including instructions.
Require a descendant on main, the pinned repository and workflow, an owner-triggered
push and both exact passing jobs. Use verified-main enrollment for owner environments. The pinned supervisor verifies publisher, repository, ancestry, unchanged CI workflow, exact checks and the existing target set before applying. The supervisor stays pinned for trust and rollback. In verified-main mode, after successful proof, preview and apply use the clean candidate renderer so the selected host fingerprint matches the activated executable. Existing target IDs and paths stay pinned. New targets, permission changes, links outside scope and workflow changes cannot silently expand that set. For a held revision the responsible agent resolves the cause, verifies the exact scope and follows the digest-bound release path. Never bypass a trust failure.

In legacy enrollment only existing approved Markdown files can change.
Changes to runtime code, the updater, tests, workflows, ownership, permissions or
unrecognized paths require separate review. These holds also cover subsequent heads
containing the same unapproved diff. Follow the manual release process to advance
the baseline. Re-enroll after manual changes to the release baseline.

At login and every 30 minutes, the native task checks for a pending transaction,
then considers the latest main. It never starts an LLM. The next eligible Codex session checks unresolved exceptions. Local state is under ~/.agent-os/promotion.
Create STOP there to pause new promotions. Recovery takes precedence over STOP.
Remove only that marker to resume. Use last.json and the release receipts to
diagnose holds. A failed install or verification restores only known transaction
values. An unknown file, owner or lock requires inspection. After rollback that
revision stays quarantined. A corrected main can proceed. Failed readback does
not authorize overwriting other edits. Keep backups local. See the recovery
procedure above for manual intervention.

To retire enrollment, disable the exact user task or boot out that LaunchAgent,
verify no active writer and no pending transaction, and preserve its local
configuration, receipts and backups before any replacement.

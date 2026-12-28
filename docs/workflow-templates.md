# Agent OS Templates

Agent OS Templates are versioned operating workflows with project-owned
configuration, tests, upgrade plans and rollback. Autonomous Delivery is the
first engineering template. It supports a single owner or a larger team.
Workers own implementation, scoped checks, corrections and direct peer review.
The integrator owns architecture, combined verification and final acceptance.

Autonomous Delivery 2.0 composes the complete portable operating model: outcome
charter, configurable teams, continuing goal relationships, request accountability,
continuous integration, independent acceptance and privacy-safe improvement. Read
[the complete scope and migration](autonomous-delivery.md),
[operations and host observations](autonomous-delivery-operations.md) and
[maintenance and semantic updates](autonomous-delivery-maintenance.md).
It is decentralized: shared records coordinate owners and peers, while routine
work does not queue for an integration lead's permission.

## Find and adopt

Run the installed launcher with templates help, list or inspect. The guide
also lists the template as a separate capability. Recommendation inspects the
named project and reports why the initial engineering template may fit.
It is a suggestion from a one-template catalog, not a comparative ranking.

~~~sh
agent-os templates list
agent-os templates inspect --template autonomous-delivery
agent-os templates recommend --project /absolute/project
agent-os templates plan --project /absolute/project --components core --channel compatible
agent-os templates adopt --project /absolute/project --components core --channel compatible --apply --plan-digest EXACT-PREVIEW-DIGEST
agent-os templates status --project /absolute/project
agent-os templates diagnose --project /absolute/project
~~~

Keep all flags from preview when applying. A changed source, configuration,
target, binding or baseline invalidates the digest. Commands return JSON.
Mutation conflicts and held writes return a nonzero CLI exit. Module calls
return the held plan so consumers can explain exact conflicts.

The core component installs the operating handbook. Runtime adds the portable
Python handoff and finite execution tools and requires Python 3.13. Examples
adds a repository-relative route fragment. Select core,runtime,examples to adopt
all components into a new project. Existing projects can adopt the contract
with core and reuse their verified implementation. The exact selected component
set is recorded. Composition refuses overlapping ownership even for equal bytes.
Version 2.0 also offers operations, containing single-owner and large-team
configuration examples. Copy neither example blindly into active authority:
configure the actual project and preview operations setup before applying it.
The installed Agent OS operations commands work with existing qualified ledgers;
they do not require migrating the optional execution runtime.

No template overwrites the project's existing AGENTS.md, CI, scripts or
.agent-context.json. Existing global adoption guidance discovers the binding.
If a project wants the optional route, merge the supplied route.json fragment
into its existing manifest using its normal source review and checks. Do not
replace that manifest. No runtime is automatically installed or executed.

The catalog lives in manifest/workflow-templates.json. Immutable source
versions live in templates/workflows/ID/VERSION. A version declares files,
components/dependencies, configuration parameters, supported platforms and
runtime prerequisites. Rendering accepts declared simple parameters only.
Unknown values, unsafe paths, links and colliding targets fail closed.

Before release, compare version directories against the previous published
main revision. A previously published directory must remain byte-identical.
Direct Git edits do not bypass this release-review obligation. Publish a new
version for a changed package.

## Ownership and configuration

The project tracks .agent-os/templates.json with the exact version, components,
configuration, update channel and file identities. Full baselines, transactions,
backups and receipts are private under the Git common directory's
agent-os-templates/projects directory, or a local templates-state directory for
a non-Git project. Enrollment paths stay in the host's private
~/.agent-os/template-projects.json. Never put these private records in Agent OS
source. Enrollment stores are cooperative local state, not authentication.

Core handbook settings such as projectName render into managed content.
Project-specific runtime choices belong to the adopted runtime.json. Its
execution profiles start disabled. Independently qualify actual executable
hashes, resources, timeout, concurrency and input/retirement requirements before
enabling a runtime profile. There are no Mikmak paths, account identities,
binary hashes or game rules in the portable package. Gate rules, roles, models
and product acceptance belong to the project. Preserve their evidence.

Windows uses process jobs and a separate drain witness. macOS and Linux use
process sessions and a witness with complete remaining group inspection.
POSIX resource estimates are distinct from Windows commit headroom and must
be qualified against actual workloads. The outer reservation does not replace
a project's inner containment and evidence. The template's trusted-worker
ownership record is not a security boundary against malicious peers.

Runtime 2.3.1 requires a successful tracking query showing only the controller
before hashing retained streams or checking source, controller and runtime
bodies after a child returns. A missing controller, survivor, failed query or
failed witness leaves the consumed occurrence in inspection without those body
reads. The final tracking check remains after verification as well. Closed raw
streams and original child status are retained on refusal. These are dated
tracking observations, not a Native birth/identity proof or continuous custody.
Existing frozen controllers and results retain their identities; using the new
runtime requires separate source, environment and application qualification.

## Stay current and recover

Existing implementations can be observed without transferring file ownership.
Use watch --project PROJECT --source scripts/worker.py --template-source worker.py,
preview its actual file identity, then apply that exact plan digest. The selected
package source must exist and the project file must be a regular tracked file.
The binding records the baseline hash and mapping. Subsequent edits trigger
applicability assessment. Watches give no permission to edit or run that file.
Template updates preserve these mappings and never overwrite watched files.
Moving an existing implementation onto an updated runtime is a separately
verified project migration. Core adoption with watches must not be reported
as automatic upgrade of the project's existing runtime.

~~~sh
agent-os templates update --project /absolute/project
agent-os templates sync --project /absolute/project
agent-os templates sync --project /absolute/project --apply
agent-os templates sync-enrolled --apply
agent-os templates rollback --project /absolute/project
agent-os templates remove --project /absolute/project
~~~

Update, rollback and removal default to preview and apply the exact digest.
Rollback restores the previous recorded owned state. Unexplained drift blocks
recovery. Journals retain completed and interrupted operations and their actual
readbacks. Stale locks require positive owner reconciliation.

Pinned projects stay on their chosen version. Compatible enrollment permits
automatic updates in the same major version, within recorded files, components
and authority. Added targets/components/authority require a reviewed update.
The three-way comparison preserves local edits when upstream is unchanged.
Divergent changes to the same file return a conflict. The implementing agent
resolves a clear merge, tests it and retries within authorization, preserving
intentional local choices.

Real CLI adoption/update records compatible projects in the host-private
enrollment registry. Direct module consumers own their enrollment integration.
sync-enrolled visits recorded projects, checks each actual binding and returns
per-project applied/pending outcomes. Missing, inaccessible, pinned or paused
projects remain pending. No new hosts or paths are discovered by broad scanning.
Use --state-home PRIVATE-DIRECTORY for a task-isolated enrollment store.
A pinned update unenrolls that project from compatible propagation.

After a verified Agent OS release, run sync-enrolled --apply and inspect each
local project readback. On session resumption and due maintenance, do the same
for enrolled projects. Offline hosts perform this after reconnect through the
existing host release/session procedure. No new recurring job or background LLM
is introduced. Keep frozen project verification checkouts on their recorded
tool version and never silently mutate an executing controller. Project
updates need their affected tests before acceptance.

## Release frozen source ownership

Runtime version 1.1.0 adds an explicit owner-only release for unchanged frozen
source that still awaits verification. Carry a distinct same-owner reminder at
the full frozen revision, then use the corrected metadata controller:

~~~sh
python -B PATH/worker.py release-claim SOURCE-ID --by OWNER --other REMINDER-ID --note "Keep verification outstanding while releasing unchanged source ownership"
~~~

The source enters nonterminal verification and the reminder enters
verification-reminder. Original source, ownership, required checks, proofs and
history remain visible. The reminder records the exact source relationship and
missing gates. It receives no source claim, runtime permission or check credit.
Release requires the recorded clean checkout, frozen ancestry and unchanged
claimed files or directory contents. Explicit reopen must atomically reacquire
all original paths before editing. A conflict leaves the records unchanged.

Use the corrected metadata controller for both records. Older controllers refuse
these editing and reminder-adoption transitions and may conservatively report an
ownership conflict. Preserve existing running controllers and their original
evidence identities. This optional lifecycle action does not relax independent
terminal acceptance or implement a persistent chat/goal supervisor.

## Improve the template from an adopter

Before completing a task that changes adopted workflow files, the responsible
agent checks actual drift, inspects the diff and classifies it. This obligation
is included in shared policy and the adopted handbook, so it runs as part of
the engineering cycle under existing task authority. It is also checked during
eligible maintenance. Software cannot decide semantic generality or prove that
an evidence claim is true. The agent and independent reviewer own those judgments.

~~~sh
agent-os templates check --project /absolute/project
agent-os templates assess --project /absolute/project --by author --classification general --reason "A reusable lifecycle defect"
agent-os templates propose --project /absolute/project --assessment ASSESSMENT-ID --input /private/proposal.json
agent-os templates review --project /absolute/project --id CANDIDATE-ID --by peer --decision approve --note "Reviewed actual code and tests" --regression /private/regression.json --compatibility /private/compatibility.json
agent-os templates promote --project /absolute/project --id CANDIDATE-ID
agent-os templates promote --project /absolute/project --id CANDIDATE-ID --apply --plan-digest EXACT-PREVIEW-DIGEST
~~~

The classification is general, adapter, project or uncertain. General fixes
belong upstream. Adapter changes need platform-specific qualification.
Project choices remain local. Uncertain changes retain the next evidence
needed. Rejected or superseded proposals retain their reasons and successors.
Use supersede --id ID --other REPLACEMENT --by ROLE --note TEXT.

Proposal input contains schemaVersion1, a new version, author, classification,
reason, sanitized:true, releaseNotes, migration and explicit files. Each file
has source and content; a new file also needs target and an existing component.
The agent supplies only extracted portable content. No bulk project copy occurs.
The adopter must first reconcile to the catalog's current version so an old
fix cannot replace newer improvements.

Regression and compatibility evidence JSON each contains schemaVersion1,
kind (regression or compatibility), candidate ID, payloadHash, exitCode0,
command (an argument array), scope and nonempty checks. Independently reproduce
the defect and verify unaffected behavior. The reviewer must differ from the
author. Hashes bind the exact proposal, source, catalog and evidence.
Changed inputs invalidate review. Obvious credential/host-path patterns are
screened, while independent privacy review remains required for arbitrary text.

Promotion makes a new immutable version and catalog entry under a source-wide
lock with a recovery journal. It does not declare publication, fleet deployment
or project acceptance. After promotion, the same agent completes validation,
full tests, independent release review, verified main publication and exact
Windows/macOS CI, then follows docs/releases.md for all enrolled host deployments.
Finally run sync-enrolled and project checks. Ordinary authorized work needs
no repeated human permission. Expanded authority and real conflicts still need
resolution. Every unresolved improvement retains its owner and next action.

## One tracked claim and two new files in 2.4.0

The opt-in command in workflow.md leaves the existing two-file mode intact.
Run at the new attached checkout. Use lowercase literal names. The first
addition belongs to the initial composition and the second is reviewed
against the corrected tracked blob. Both endpoints are full Git tree IDs.
The base is a full commit ID. The checker compares all three recursive
differences and the direct tree entries. It accepts no extra differences.

Use the synthetic records in tests/fixtures/transfer-additions.py as the
exact format reference. Keep real records private. An authorized receiver
must independently authenticate the original judgments, closure and current
applicability, bind all original file hashes and lengths to the four
stage-specific attestations, then select the manifest on a separate trusted
channel. The receiver controls the ordinary file at
`COMMON/worker-flow/selection/SHA256.json`. The SHA256 argument must come
from that independent channel. No controller command creates this file.
The controller checks the declared attestations, hashes, scopes and Git
objects. It cannot authenticate people or interpret arbitrary external
verdict formats. Refuse missing original evidence, unknown roles, conflicting
or superseded decisions, untrusted custody or unverified issuance.

Retain original complete preview bytes and an independently recorded
pre-attempt baseline. Bind a new 32-character lowercase hex attempt and
the exact preview digest into both consent and approval. Under exclusive
writer and checkout custody append `--apply DIGEST --attempt ID --review FILE
--review-sha256 HASH --consent FILE --consent-sha256 HASH` once. Both rows
and histories are saved under the same immediate transaction.

After confirmed writer termination use `transfer-readback OLD --to NEW
--owner AUTHOR --by REVIEWER --preview FILE --preview-sha256 HASH` with the
same six authorization options. This is a read-only comparison. Keep source,
indexes, authority records, holds, identity, original launch, transaction
and response evidence separately and require independent verification.
An unchanged pair requires affirmative nonissuance evidence or a proven
pretransaction refusal or rollback to distinguish those outcomes. A paired
result requires both complete postimages and unchanged prior histories.
Record a lost, truncated or failed response as such even after confirmed
commit. Missing evidence, unilateral writes, extra changes, redirection or
uncertain custody mean unresolved. Stop without replay, repair or release.

## Diagnostics, measurements and verification

Status and diagnose show current version, update channel, customizations,
compatibility and interrupted work. Inspect shows deprecation and replacement.
Configuration variants and components compose only where ownership is disjoint.
A major version or changed acceptance contract requires an explicit migration.

Optional bounded measure --input JSON accepts schemaVersion1 with samples.
Each paired sample declares matched source, inputs, acceptance, accepted boolean,
beforeSeconds, afterSeconds and failures. Count all workers, failures, retries
and rework. The result reports elapsed totals and accepted outcomes. It does
not establish account token, credit or quota savings. No continuous usage
collection is enabled by template adoption.

Run npm run validate, npm test and git diff --check. Tests cover independent
two-project propagation with a reproduced defect, local customization,
rollback, privacy, failed/stale review, path links, concurrent writes and
actual Windows/POSIX runtime fixtures. Hosted CI qualifies both supported
owner environments. Preserve exact revision, runtime and evidence when reporting.

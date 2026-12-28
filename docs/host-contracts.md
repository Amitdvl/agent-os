# Explicit host contracts

A source repository can contain more capabilities and profiles than one owner
has selected. An exact host contract declares that intended subset, reviewed
entrypoint/version variants, instruction body/suffix and machine-owned exclusions.
It does not infer selection from whatever happens to be installed.

The Windows owner contract is `manifest/host-contracts/windows-suite.json`.
Its portable instruction sources preserve every-goal orchestration, the selected
adaptive Astra/Sol routing without a preferred model and existing safety/authority rules. Other source profiles
remain available with their own explicit activation policy. A declared source pin
describes reviewed provenance, not proof of an executable's installed version.
Tool variants may name a declared `registrySource` to preserve platform-specific
provenance in the local inventory. It does not change or authorize installation.

### Model selection for Codex chats

Only GPT-6.3 Astra (`gpt-6.3-astra`) may design or code important systems
that govern our work, including dispatch, automation, verification controllers
and release infrastructure. Recheck pending and active assignments when this
rule changes. Verify the actual author and assigned effort before work and
on resume. Hold mismatches and route system changes to a verified Astra owner.

Mikmak game delivery stays on GPT-6.1 Sol (`gpt-6.1-sol`) at High, including
game leads, workers, reviewers, coordination and automated game work. Keep
game ownership through handoffs. Separate infrastructure authorship from game
work in mixed assignments. Independent reviewers report findings to the author.
There is no automatic switch after a batch. The following choice applies only
outside these assignments.

Choose Astra Medium (Low for routine work) or Sol High by task fit and observed
results. Neither model is preferred. Honor explicit user and batch assignments.
Switch in either direction when warranted and verify the effective settings.
Keep safety and access rules in force.

Game asset sourcing is a reason to consider prior Sol High results. It does
not assign a whole project to Sol. A batch stays on its assigned model until
its agreed conditions are met. There is no automatic return target.

For an authorized Sol batch with an agreed return to Astra, use the message and return procedure in
[coordination](../skills/orchestration/references/coordination.md#model-routing-and-return).
The coordinator verifies each switch. The lead accepts the whole source batch
before its return to Astra. Keep identifiers and live routing records outside Git.

The human may instead authorize individual returns. In that case the lead
accepts each chat's coherent source batch and identifies its next task before
the coordinator changes that chat. Completion elsewhere is not a barrier.
Retain the current model when further source work is imminent, a live run or
critical investigation would be disrupted, or switching is unlikely to repay
the context and rework cost. Waiting alone does not justify a switch.

Use a stable task boundary and preserve source and acceptance criteria.
Record the reason, next task and verified model/effort in the local routing
record. Stay with that model through the coherent next batch, reassessing on
completion or a demonstrated limitation. Repeated failed transfers for the
same work family favor retaining its effective model. Do not introduce fixed
cooldowns, extra trial runs, claimed quota savings or automatic cycling.
These individual-return rules require explicit human authorization and do
not alter an existing whole-batch assignment by themselves.

New delegation evaluation cases use Astra Medium. The optional `--low`
comparison runs the same brief at Low. The old `--terra` spelling remains an
alias for the optional pair. Version 1 receipts retain their original settings
when graded.

### Check the effective Codex launch model

When reconciling a model-policy mismatch, read the allowed names from the
selected instruction profile. On the intended host, check the native Codex
model catalog and the effective model and effort of a fresh launch with no
model override. The app-server's `model/list` and ephemeral `thread/start`
readback can establish selection without a model turn. A successful small
turn on that launch separately establishes that the provider accepted it.
For a child, inspect its actual model and effort after dispatch. Record the
host, client, and whether the evidence came from launch metadata or a turn.

If the owner chose a different supported default, update only the user
configuration's `model` key through the native config interface. Preserve
effort and other keys, then repeat the fresh-launch check. Existing chats or
project overrides can retain their own settings. The private config stays
host-owned. A selected twin audit verifies the distributed instruction text;
runtime readback verifies which choice took effect.

## Preview and lifecycle

```sh
node bootstrap/cli.mjs update --hosts codex --host-contract manifest/host-contracts/windows-suite.json --json
```

Review the exact operation list and conflicts before applying. Existing explicit
task authority still controls changes; this option does not authorize installing
binaries, services, granting access or changing credentials. Ownership
reconciliation can adopt only exact reviewed source matches through the existing
guarded lifecycle. Unknown content, changed selected assets and unknown global
preambles/appendices remain conflicts before writes.

The selected repository-relative path, host scope and rendered-source fingerprint
are stored together in the machine-local ledger. Later update, status and doctor
commands reuse that host scope when `--hosts` is omitted. Source, selector or
scope drift requires explicit review. Private config is preserved. An explicitly
declared suffix makes the complete instruction file owned by this exact contract
and any new appendix requires deliberate reconciliation. For new standing rules
edit the source template first and leave the live file to the approved release.
See [Windows instruction changes and exact-match recovery](releases.md#windows-standing-instructions).

For an older mixed-host ledger, preview the already-applied Codex selection with
both flags. This plan compares the selected live files to the current render and
reports any mismatches. An approved apply records the verified scope and updates
ownership in the ledger. Unselected host records are retained.

```sh
node bootstrap/cli.mjs reconcile-ownership --hosts codex --host-contract manifest/host-contracts/windows-suite.json --json
```

Host-owned rule declarations preserve private execution authorization instead of
generating new allow rules. They require an explicit reason and are reported as
outside portable rule comparison. They grant no execution permission. Previously
owned unselected targets retain their old ownership and hashes, with drift shown
as retained diagnostics; a scoped Codex update does not mutate unrelated Claude
guidance or private rules. Selected drift still blocks the selected batch.

## Exact audit

Run `npm run audit:windows` on the Windows owner machine for the standard
`.codex` and `.agent-os` layout. The audit is read-only and returns a failing
exit code for drift. For other layouts, pass the configured live registry, tool
root, skill root and instructions to `scripts/twin-audit.mjs --selection`.

Run the live audit after a selected update, reinstall, or workflow change and
before publishing a portable mirror. GitHub Actions runs source validation,
tests and whitespace checks on Windows and macOS for pull requests and pushes
to `main`. The owner-machine audit checks the actual installation.

When a Codex or tool release changes instructions, discovery, context handling
or worker coordination, compare the shipped behavior with a representative run
before changing the host contract. Verify that required instructions and
references load and that the run retains enough evidence for acceptance. If
evaluating an efficiency improvement, compare total usage per accepted result,
including cache effects, retries and integration.

The exact audit validates these properties.

- Known, unique selected IDs and explicit reasons for host-only items/variants.
- Repository-contained expected source paths; canonical installed roots and
  discovery-link declarations.
- Exact selected entrypoints, routing, and complete selected package files.
- Exact declared managed body, profile markers and suffix, with no undeclared
  instruction text before or after it.
- Presence of required instruction dependencies and rejection of undeclared
  installed artifacts.

Unselected absent optional packages are not missing owner dependencies. An
installed undeclared package is drift. Missing selected helpers or references
are failures. Host-only exclusions are explicit inventory, never blanket ignores
for mismatches. Legacy all-source auditing remains available without a selection.

Tests challenge missing routes/helpers, modified security and model restrictions,
unknown artifacts, path escapes, source/version drift, lost discovery links,
unknown instruction wrappers, and preservation of private/unselected state.

## Checking an enrolled host

The pinned supervisor and the active launcher have different jobs. The supervisor
can stay on the enrollment revision while the launcher advances to a newer
approved commit. Compare the launcher's revision with the verified receipt and
the current upstream head. Do not move the supervisor to clear a version gap.

Read the most recent local poll in `~/.agent-os/promotion/last.json`. A
`current` or `promoted` result requires no action. A pending transaction
takes priority over updates. A `restored` or `quarantined` result means
inspect the failed revision before considering it again. A `held` result
can be transient while CI runs. Check the latest run for the exact head
before treating a hold as a policy decision. For an unresolved recovery
preserve the ledger, journal and installation and consult the
[release runbook](releases.md). Keep these records on the affected host.

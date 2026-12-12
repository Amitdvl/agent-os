# Agent OS releases

GitHub `main` is the shared source of truth. Use a topic worktree for development.
Use a clean detached checkout per deployed revision. Keep the previous good
checkout until recovery has been verified. Keep personal settings, credentials,
and installation evidence on the host.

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
3. Fetch and stage that exact SHA on both hosts. For example, from the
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

For an approved rollout, append `--apply --plan-digest <preview-digest>` to
the very same preview command. A changed target or ledger invalidates approval.
The installer uses the lifecycle lock, saves its inputs and old file contents,
records the targeted changes, applies the plan, and verifies the result. It
changes the launcher last. Read back the commit and live outputs using
`node scripts/release-report.mjs --checkout <clean-checkout>`. Run the
configured platform twin audit as well.

Record the GitHub commit and hosted check URL, both host reports, and the
local receipt names. Reports and receipts complement each other. GitHub tracks
authored changes. A host's `~/.agent-os/releases/` and `~/.agent-os/backups/`
track the exact revision, selected target hashes, prior link literals, previous
release, and outcome. Keep raw artifacts local.

## Recover and keep current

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

Run the release report on a schedule on each host. On a new head, verify CI and
stage the candidate. On drift, record the exact issue, its owner, and the next
action. Keep deployments explicit until both hosts have demonstrated promotion
and recovery. Never move a checkout while an active launcher or discovery link
executes code from it. A conflict-free Git operation alone cannot authorize a
live change.

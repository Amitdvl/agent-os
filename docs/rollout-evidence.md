# Owner rollout evidence

Run `node scripts/rollout-check.mjs FULL_SHA PRIVATE_JSON` from the reviewed
checkout after the [release steps](releases.md). Use the current verified
owner main SHA. Keep the JSON and underlying receipts outside Git. This is a
consistency check on operator-collected evidence. It does not contact services,
prove the authenticity of reports, grant permission or apply changes.

## Inventory

Set `schemaVersion` to 1 and `revision` to the full SHA. Provide two arrays.

- In `discovery`, include one record per source, named `enrolled-machines`,
  `connected-hosts` and `cloud-catalog` in the `source` field. Give each a
  private `evidence` reference, `complete` flag and `targetIds` array. Read
  every catalog page. Reconcile known offline targets and aliases before
  marking a source complete. Retain stable private IDs across sources.
- In `targets`, include each configured ID once with `id`, `kind` and
  `status`. Use `verified` only after live readback. Record unresolved
  `holds` and `failures` as arrays at the root or on the target. Keep a
  pending target in the inventory, with its owner and next recovery action.

## Required evidence

For each `windows` or `macos` target, include `readback` with `evidence`
and the full `report` object from `scripts/release-report.mjs`. Include
`twinAudit` with `revision`, `exitCode` and `evidence` from the host audit.
Use the enrolled host’s own reports. Verify backups and project sync as
described in the release procedure.

For every `cloud` target, follow the [private Cloud procedure](context-efficiency.md#private-codex-cloud-environment).
Check the published configuration, not just an editor draft. Do not disturb
the setup chat’s working branch. Collect the following objects.

- `configuration` includes `revision`, `evidence`, `private`, `repositoryMatches`,
  `branch` (main), `published`, `runnable` and `startSkillSha256`. Compute
  lowercase SHA-256 over the saved text in UTF-8 after converting CRLF and CR
  to LF and removing one optional final LF. Compare with the committed template.
- `shell` includes `revision`, `fresh`, `evidence`, `checkout` (revision and
  clean flag), `cli` (fromCheckout flag and evidence), `help` and `trials`.
  Both command objects require revision, exitCode and evidence. Include the
  actual JSON from `agent-os context trials` in `trials.result`.
- `freshChat` records `status` as `verified` with revision and evidence when
  independently tested. Use `unavailable` with a reason if a new chat cannot
  be tested. A failed test stays failed. Report this distinction to the owner.

Exit 0 indicates complete required evidence. Exit 1 indicates gaps. Exit 2
indicates an input or invocation problem. Keep the output with the private
receipts, follow up on each gap, and repeat discovery if main or scope changes.

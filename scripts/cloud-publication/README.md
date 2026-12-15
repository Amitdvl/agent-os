# Cloud publication runner

## Active release path

Use the existing dedicated environment setup task for snapshot publication.
Its Summary panel has **Open environment panel** and **Save for future chats**.
The ordinary **Update environment** control has produced a new version with
stale source. Keep that extension route on hold. Never clear a failed attempt
using the separate dedicated publication. The CLI below is for diagnostics
and controlled qualification only.

1. Check the saved private entry, repository, branch, Start and other settings.
   Record the source configuration, latest published version, setup draft
   and base, clean branch and HEAD. Preserve a verified copy of nonsecret
   recovery evidence outside the runtime. Respect edits, pauses and other work.
2. If the dedicated setup shows **Environment changed**, independently review
   the exact recovery plan first. **Load latest base** can replace the runtime.
   Check source, draft base and latest again. Never replay stale settings.
3. Stage only the current reviewed, CI-passing release from a known clean
   predecessor. Use the checks in `stage.sh` including origin, ignored files,
   ancestry and fast-forward only. Run `capture-restoration.sh` as a staging
   check. Confirm every setting and the full Start against the verified release.
4. After independent review, require **All changes saved**, disabled **Apply
   to this chat**, and enabled **Save for future chats**. Save once and retain
   the **Publishing** and **Published** observations. Check the new version
   on the same saved entry. Do not retry a save on a reconnect failure.
5. Launch a separate ordinary task. Capture primary connected status, pristine
   checkout, CLI, help, trials and final status as described below. Check the
   full Start and disabled Apply. Use `verifyCapture` and the fleet checker
   with separate versioned evidence. Preserve setup failures independently.
   Never update the fresh task to turn a failed restoration into a pass.

## Extension qualification

Use only the owner’s existing signed-in browser and matching task tab. Never launch a separate profile, copy browser data or close the owner’s tab. The CLI uses the owner's scoped extension for preview and publication. Only verification of a separate fresh task requires a supplied page adapter. Unattended enrollment is pending live qualification.

Run node --test *.test.mjs in this directory before staging. Use extension/prepare.mjs with the absolute private configuration path and a fresh private bridge directory. Register the generated host.json for the current user only and load the generated extension in the intended Chrome profile. Keep the existing task open. An extension code update requires an extension reload and a refresh of the idle task tab. Confirm protocol 5 in status.json before submitting work. Never queue a publication to test connectivity.

Set bridge to the absolute private bridge directory. Its sibling evidence directory must be the configured evidence path. Use ordinary directories and a regular current-release.json file. For a changed Start, the publisher checks the single pending edit before applying it to the existing task. It checks the applied text again before updating the saved entry. If the runtime rotates its host key, hold SSH and verify the new fingerprint independently through the authenticated task before changing the scoped pin. Retain the previous pin. Never automatically trust a newly presented key.

Keep configuration and receipts outside Git. Provision the official
SSH connection for the exact existing Edit task, and verify its host key using
the Codex SSH instructions. The runner uses the existing `ssh` client and the
configured alias without prompting.

The JSON configuration has `evidence`, `enrollment` and `checkout`
as absolute paths. Set `sshConfig` to the absolute path of the owner-controlled
private OpenSSH configuration outside Git. Bind its alias to the exact Edit
runtime with a verified host key. Recheck the binding if the runtime changes.
Run `node scripts/cloud-publication/publish.mjs connection ABSOLUTE_CONFIG`
to check the clean previous checkout without fetching or publishing. This
diagnostic gives no release approval or published-version evidence.
The enrollment is the existing private verified-main
promotion configuration. The checkout is the clean detached release source.
Supply full `revision` and `previous` shas, the already verified existing
`editUrl`, its `setupSshAlias`, the saved `sourceConfig` ID and its
`priorVersion`. Keep IDs and profile data private.

Pass preview mode with the exact existing Edit tab to inspect the Start text without publishing.

Before `publish`, the release coordinator must supply the original independent
review as `<revision>-review.json` and maintain `current-release.json` in the
private evidence directory. The latter is a local trust boundary. Only the
coordinator should write it. Set `decision` to `GO` only after accepting that
review, pin `revision`, `previous`, `sourceConfig`, `priorVersion`, and `editUrl`
and also bind bridge and setupSshAlias from the reviewed plan. Require private and safeToUpdate true, repository Amitdvl/agent-os, branch main, expires as an epoch millisecond value within 15 minutes with more than 550 seconds remaining before staging and 330 seconds before the publication attempt, plus lowercase hex SHA256 digests of the exact review
and SSH config files as `reviewSha256` and `sshSha256`. Replace the decision
atomically with a hold on revocation. The runner checks the binding and
freshness, not the substantive verdict inside the independent review.

Include a `base` observation in the coordinator decision. Supply `editUrl`,
`observedAt` (epoch milliseconds) and the nonsecret `structuredContent` status
fields from the authenticated Edit task. Capture the environment ID, source
configuration ID, source and latest published version IDs, spec and observed
spec revisions, connectivity and failure. Both versions must equal the prior
version. An observation older than five minutes blocks staging or publication.
Keep exclusive ownership until the immediate version readback is recorded.

Invoke the adapter with `publish` for an approved release. It fast-forwards
the existing setup checkout when clean, compares the whole Start text, and
publishes through the product control. One durable attempt record is exclusive
per revision. If a write is uncertain, inspect the product before retrying.
The UI receipt means Cloud verification is pending. The coordinator must
exclusively create `<revision>-publication.json` before expiry with a new
observation from the same Edit runtime using the same three fields, plus
`revision`, `clearance` (decision digest), `editorId` (editor result ID)
and `exclusive: true` only for an uninterrupted single-writer operation.
The source must remain on the prior version and latest must advance.
These observations rely on the coordinator for origin and attribution.
Never backfill them after another save. A later correction has separate
evidence and cannot clear the original attempt. Keep unattended operation
on hold when primary observations or a fresh restored checkout are missing.

For verification, start a separate ordinary task from that saved environment
and retain primary runtime status, untouched source snapshots with command
exits, and fresh shell help/trials receipts using the existing release
evidence procedure. Run `bash --noprofile --norc
scripts/cloud-publication/capture-restoration.sh FULL_SHA` from the new task.
It stops on a stale or dirty source before running the trials. Save the
original runtime status calls before and after that command as
`environment_status.json` and `after.environment_status.json` in the receipt
directory. Supply `freshUrl` and the private `restoration` receipt
directory. The `verify` mode checks the new version binding, the checkout
and the trials and reads the full Start text from that fresh task's Environment
panel. Retain the original receipts and run the normal fleet rollout checker.

This runner requires a qualified authenticated checkout and browser lane
before enrolling unattended operation. Keep the rollout pending if the
browser profile, SSH binding, expected controls or fresh-task readback fail.
The publisher runs a strict fresh SSH shell after the save. To repeat that
read-only check without publishing, use
`node scripts/cloud-publication/publish.mjs shell ABSOLUTE_CONFIG`.
It verifies the origin, clean work branch and revision before and after
checking the checkout CLI, Node, help and all eight synthetic trial arms.
Store the private receipt with the release evidence. It does not prove a new
task restored this version. Never retry publication because SSH failed.

Before updating, the control must be enabled for agent-os and Apply must be
disabled. The footer must say “Started from agent-os” or “No pending edits”.
After a changed Start is applied, only “No pending edits” is accepted.

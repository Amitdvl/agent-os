# Maintain every Agent OS installation

At the start of an eligible working session run `node scripts/maintenance.mjs` in the active release. Check affected areas immediately after changes even if recently checked. Use the actual host registry, launcher and selected contract. Do not delay urgent work or expand a read-only request. The first eligible session catches up missed intervals. The native release updater remains separate. Do not schedule replacement Codex jobs.

## Daily drift check

After verifying the active host release, run agent-os templates sync-enrolled
--apply for explicitly enrolled projects and retain per-project readback.
Inspect unresolved assessment and promotion records when the corresponding
project is in scope. Never scan unrelated repositories or copy their files.

Compare the active release report, launcher, receipt, enrolled supervisor, native scheduler and latest poll with main and exact macOS and Windows CI. Check `agent-os status --json`, `agent-os doctor --json` and the configured twin audit from the active release, including guided topics. Separate optional readiness from managed drift. Follow [release recovery](releases.md) for stale polls, failed readback, pending transactions or quarantine. Preserve backups and deliberate stops. Resolve ordinary failures, report unresolved blockers once and retry on reconnect. Keep host evidence private.

For the owner release, reconcile the full environment inventory and the last
private rollout evidence with verified main. Retry pending targets using
[the release procedure](releases.md), including private Codex Cloud. A healthy
machine does not clear another environment’s outstanding verification.

## Weekly registered tool upkeep

Read the declared tool contracts and routing. Use the [tool update procedure](../templates/automations/local-tool-updater/automation.toml) with the actual registry and source paths. Only upgrade already installed eligible tools individually through their existing manager after confirming the official publication is at least 48 hours old. Skip manual, excluded, unavailable and unresolved tools. Never add a tap, install missing software or change accounts. Respect blocks and explicit user limits. Recheck installed versions before retries. Verify help, version, command path and a safe smoke test. Update live and portable metadata together. Check discovery and HUD, regenerate the map, run validation, full tests, diff and twin audit, publish and deploy through the release procedure. Batch verified changes. Never recursively start tool upkeep from its own release.

## Fortnightly skill audit

Run `node --experimental-strip-types skills/skill-cleaner/scripts/skill-cleaner.ts --no-logs --check --json`. Compare actual prompt coverage with the installed inventory and modeled budget. Recheck transient entries. Use the read-only Skill Cleaner procedure with a three-month, 300 MB maximum for permitted usage analysis. Report truncation, omissions, duplicates, long descriptions and inactive candidates. Verify desktop inventory separately. On owner Codex installations with confirmed clipping, use the supported user config `[skills]` setting `max_context_tokens = 10000` where available. Where the installed client lists the stable feature `omit_skill_descriptions` and omits descriptions, set `omit_skill_descriptions = false` under `[features]` for owner installations. Preserve other settings and explicit owner limits. Compare both system and bundled clients with their own executables. A bundled CLI check alone cannot attest to a running desktop session. Verify effective prompt coverage after the change. See the [Codex configuration reference](https://developers.openai.com/codex/config-reference/). No automated deletions, disabling, moves or private content in reports.

## Close each duty

Keep command results, tested revision and exit codes locally. Only after a successful check record `node scripts/maintenance.mjs complete NAME FULL_SHA` with the active revision and one of `drift`, `tools` or `skills`. Verify the due list again. These receipts record the agent's attestation, never release authority. A failure, skipped duty or offline host remains due. Reuse fresh evidence for equivalent inputs. Report unresolved gaps with the affected environment and next action.

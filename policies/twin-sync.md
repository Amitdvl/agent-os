# Twin Synchronization

Treat the Agent OS source checkout as the privacy-preserving twin of reusable
local workflow behavior. When an agent changes a portable local tool, slash
command, reusable skill, policy, routing rule, allow rule, install/setup
contract, or tool inventory, it must update the matching Agent OS manifests,
templates, generated behavior, documentation, and tests in the same task.

Before completion, run Agent OS validation, its full tests, `git diff --check`,
and the configured twin audit against the owner machine's declared live sources.
Commit the intended Agent OS mirror change locally, then push it to the
configured Agent OS `origin` default branch before completion. A pushed feature
branch alone does not satisfy publishing: apply the mandatory default-branch
completion rule and required review/CI process. Never force-push or push
unrelated project work. If `origin`, authentication, or the push is unavailable,
report the exact blocker rather than claiming the change is published. A
machine-only item must be an explicit inventory exclusion with a reason, never
an undocumented omission.

Mirror only portable contracts. Never copy credentials, secret values, sessions,
private archives, recordings, identities, account data, or machine-specific
absolute paths. This is one-way synchronization from local workflow behavior to
portable source. Private state stays on its original host.

Standing Agent OS release authority. Whenever a change lands on main, Codex must ship the verified revision to every configured Agent OS environment, including Windows, macOS and private Codex Cloud, without asking for routine human review or another deployment approval. Follow docs/releases.md. Inventory enrolled machines, connected hosts and every saved Cloud catalog page. Verify each configured Cloud Start skill and checkout on every release, even if the template is unchanged. Require scripts/rollout-check.mjs to pass before reporting complete deployment. Verify owner origin, exact hosted checks, independent release review, clean pinned source, enrolled scope, local plan digest, backups and readback. Preserve private state, local edits, host selections, explicit pauses and narrower user limits. No new machines, credentials, privileged installs or unrelated actions are authorized. Resolve routine failures autonomously. Keep unreachable, held or failed hosts pending, retry on reconnect and report each host’s verified revision or concrete blocker. Never equate publishing or CI with deployment.

Codex owns ongoing maintenance. On the first eligible working session when due, read docs/maintenance.md from the active Agent OS release and complete the daily drift check, weekly registered tool upkeep and fortnightly skill audit. Also check affected surfaces after changes. Use host-local dated receipts, catch up missed work and retry failures without duplicate upgrades. Respect read-only tasks and explicit restrictions. Do not create recurring Codex jobs for these duties.

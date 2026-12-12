---
name: agent-os
description: Manage or diagnose the installed Agent OS profile, packs, generated files, manifests, and deployment plans.
---

# Agent OS

Use `agent-os context help` for project reads, evidence and handoffs. The shared command works from any project. Load the [context guide](references/context.md) when choosing a view, evaluating a gate or resuming work.

Use the Agent OS CLI for profile status, diagnosis and installation previews. For manual changes, only pass `--apply` after the user reviews the exact target paths and plan and explicitly requests deployment. Preserve selected host contracts, ledger ownership, delimited instruction blocks and private state. Resolve unexpected drift before writes. Missing tools and authentication require human action.

Mirror portable workflow changes in Agent OS. Run validation, tests, diff checks and the configured owner twin audit. Record reasoned exclusions for machine-only assets. Keep credentials, sessions, archives, identity and machine paths private.

For an enrolled per-user updater, the pinned supervisor handles only owner-published updates within the approved scope and exact CI checks. Inspect `~/.agent-os/promotion/last.json` for exceptions. Follow docs/releases.md for holds, recovery and re-enrollment. Never manufacture approval by invoking the supervised writer directly.

---
name: agent-os
description: Use before changing global Codex instructions, standing rules or an Agent OS managed file. Manage profiles, manifests and releases.
---

# Agent OS

For standing instructions, locate the owning contract first. On Windows the entire managed `~/.codex/AGENTS.md` is generated, including its footer. Never edit or append to that live file. Change the owning template in a dedicated source worktree, verify it, publish and wait for CI, then preview the pinned release. Deploy only after exact plan approval. If someone already changed the live file, preserve it and follow the matching-instructions recovery in `docs/releases.md`. Never edit the ledger or switch the launcher by hand to clear drift.

Use `agent-os context help` for project reads, evidence and handoffs. The shared command works from any project. Load the [context guide](references/context.md) when choosing a view, evaluating a gate or resuming work.

Use the Agent OS CLI for profile status, diagnosis and installation previews. For manual changes, only pass `--apply` after the user reviews the exact target paths and plan and explicitly requests deployment. Preserve selected host contracts, ledger ownership, delimited instruction blocks and private state. Resolve unexpected drift before writes. Missing tools and authentication require human action.

Mirror portable workflow changes in Agent OS. Run validation, tests, diff checks and the configured owner twin audit. Record reasoned exclusions for machine-only assets. Keep credentials, sessions, archives, identity and machine paths private.

For an enrolled per-user updater, the pinned supervisor handles only owner-published updates within the approved scope and exact CI checks. Inspect `~/.agent-os/promotion/last.json` for exceptions. Follow docs/releases.md for holds, recovery and re-enrollment. Never manufacture approval by invoking the supervised writer directly.

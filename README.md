# Agent OS

Use the [execution supervisor](docs/execution.md) to track open objectives, recover unfinished work and check completion in Codex. Bookmark the private file returned by `agent-os execution dashboard` for ongoing updates.

Agent OS Templates provides named, versioned workflows. Start with
agent-os templates list and templates inspect --template autonomous-delivery.
Read [workflow adoption, improvements and updates](docs/workflow-templates.md)
for project enrollment, independent verification, automatic compatible updates
and rollback.

Agent OS is my opinionated portable workflow for Codex and Claude Code. It supports the full workflow on macOS and a named Windows Suite containing every documented Windows-compatible capability. It packages policy, commands, skills, capability manifests, and a guarded installer without packaging credentials, sessions, archives, identity, or machine-specific state.


## Find a rule, tool or workflow

[Browse the capability map](docs/capabilities.md) · [Change a behavior](docs/navigation.md) · [Track maintenance](docs/navigation.md#what-keeps-agent-os-current) · [Verify and release](docs/releases.md)

```sh
node bootstrap/cli.mjs guide WhatsApp archive
node bootstrap/cli.mjs guide --kind tool wacrawl --limit 1
node bootstrap/cli.mjs guide --topics
```

Before expensive parallel work, [check host memory and repeated helpers](docs/memory-pressure.md)
with `agent-os memory --samples 2`.

The guide shows portable sources and checks. Use `agent-os status --catalog --json` for installed state.
[Guided Portable](docs/navigation.md#choose-the-instruction-view) offers a short opening brief and local task instructions. Existing profiles keep their full instructions.

## The easy path: ask Codex

You do not need to understand local tools, registries, vaults, or shell commands.

1. Install Codex (or Claude Code) and sign in with your own account.
2. Clone this repository, or give Codex its repository URL and ask it to clone it into a normal user-owned folder. On Windows, setup selects the `windows-suite` profile, deploys the documented Windows-compatible subset, and reports excluded macOS-only tools.
3. Open the cloned repository in Codex and paste this:

```text
I want you to onboard this computer into Agent OS from the repository currently open.
I am nontechnical. First inspect the repository and prerequisites, then explain
the setup plan in plain English. Set up the safe core, verify it, and then set
up every Agent OS capability pack that is compatible with this operating system
and their shared tool instructions. Report platform-excluded tools clearly.
Use preview mode before each change and verify every completed step. Install a
local tool only through Agent OS's reviewed install flow and only after I have
explicitly confirmed that named tool. Create only my own independent vault
placeholders when a service needs them. Never copy another person's credentials,
browser data, sessions, archives, vault, identity, or personal files. Stop only
when I must sign in, approve a permission, choose an account, or decide whether
to install a specific optional tool. Finish by showing what is ready, what needs
my action, and the next simplest step.
```

Codex can then validate the repository, preview and install the safe core,
deploy the selected workflow instructions, check system readiness, and explain
missing tools in plain language. It does not need your secrets to do that.

## The few things only you can do

Agent OS deliberately pauses for personal actions that cannot be shared safely:

- sign in to Codex/Claude Code and any service you choose to use;
- approve OAuth, browser-extension, or macOS privacy prompts;
- decide whether to install an optional local tool;
- create your own encrypted-vault key and enter your own service credentials.

Those steps give you the same workflow structure and tool guidance without
copying another person's accounts, messages, browsing state, recordings, local
archives, or secrets.

## Manual path

For everyday project work, `agent-os context project` finds the local instructions and workflows. `agent-os context help` lists compact file, JSON, Git, test evidence and worker views. These commands are shared across projects and expose a read-only MCP interface for other clients. See [context efficiency](docs/context-efficiency.md).

If you prefer commands, use [the quickstart](docs/quickstart.md). The
[fresh-Mac walkthrough](docs/fresh-mac-walkthrough.md) explains every step;
[architecture](docs/architecture.md) and [inventory](docs/inventory.md) record
the underlying design and audit evidence.
Use the [release runbook](docs/releases.md) to publish, promote, audit, and recover
Mac and Windows installations.

## Measure Codex work

Use the [finite efficiency checks](docs/codex-efficiency.md) to inspect a project,
profile local responses, compare thread strategies and evaluate matched outcomes.
Discover the commands with `node bootstrap/cli.mjs context project --route efficiency`.

## Maintainers: keep the twin current

Refresh the generated capability map with `npm run guide:build` after changing catalog sources.

Agent OS is the privacy-preserving twin of its owner's reusable local workflow.
When changing a portable local tool, slash command, policy, routing rule, or
setup contract, mirror that behavior into this repository in the same task and
run validation, tests, `git diff --check`, and the configured twin audit. The
`trunk-finish` skill applies automatically to completed repository implementation
work: verify, commit intended changes, merge into the repository's default branch,
and push that branch before reporting completion. A pushed feature branch alone
is not completion. Explicit draft, PR-only, local-only, or no-push requests limit
the scope. Required reviews, CI, and branch protections still apply; report real
blockers as unfinished work. The standing rule authorizes ordinary finishing
without another merge/push decision. Never force-push or publish unrelated work.
Machine-only items need an explicit exclusion; credentials, sessions, archives,
identities, and machine-specific paths must never enter this repository.

Portable workflow sources include the read-only Skill Cleaner contract, the
measured `half-bounce` workflow for native macOS app readiness, paused
automation templates, and optional hook templates. They are not scheduled or
installed automatically; each destination chooses and configures them locally.

## Adaptive inquiry

For substantial implementation and reusable-kit work, [engineering lessons](docs/agentic-engineering.md) covers finite scope, ordinary-path proof, interaction review, evidence reuse, resource ownership and release closure. It is a practice guide; project-specific evidence stays in its consuming repository.

Substantial Codex work must belong to a matching Codex project. Codex reuses or creates the project, automatically moves its main and related worker chats, places future related chats there, and verifies membership. This organization is the agent's responsibility; unsupported creation or movement must be reported as unfinished with the exact blocker. See [the project organization policy](policies/orchestration.md).

[WWWWH](docs/wwwwh.md) provides optional guidance for adaptive, goal-oriented inquiry.
Comparative benefit over ordinary assistance has not been demonstrated; see the
usage and evaluation limits before adopting it.

## Reusable design kits

[Monochrome Workspace](docs/design-kits.md) packages a clean white-and-black workspace aesthetic as reusable files and code. Use it directly in any project or discover it through `$monochrome-workspace` in the creator pack. Impeccable is optional.

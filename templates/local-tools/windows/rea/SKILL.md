---
name: rea
description: Use only when the user invokes $rea or explicitly asks to use REA for reverse-engineering selected apps, binaries, JavaScript/Electron bundles or recorded artifacts.
install_source: npm:rea-agents
source_pin: 7.1.0
---

# rea

This managed template routes Agent OS to the upstream `rea` binary after the user has deliberately installed it. Binary presence does not prove authentication. Read sibling `routing.md` before operation; it preserves detailed workflow, freshness and write safeguards. Verify examples against current installed help before relying on flags.

## Setup and configuration

Install only through the reviewed source plan. Configuration path: <caller-selected artifacts and task-local Evidence outputs; no login required>. This is a placeholder for the new user's user-owned data root; authentication is never copied.

## Tool-specific workflow

Use REA only when the user invokes $rea or explicitly asks to use REA. Ordinary reverse-engineering requests do not activate it; keep the CLI available on demand. Install the official pinned package with npm install --global rea-agents@7.1.0; binary rea is on the package-manager PATH. Read sibling routing.md for exact scope and safety. CLI-first use needs no account, API key, upstream setup or MCP registration. Use --json plus --filter-output for bounded structured output; --token-limit cannot be combined with --json. Preserve Evidence provenance, hashes, confidence and limitations; inferred pseudocode is not original source. On-demand upstream references: https://github.com/morluto/rea/tree/main/docs. Updates require a reviewed new pin and refreshed contract.

## Data and authentication

- Data root: <caller-selected artifacts and task-local Evidence outputs; no login required>
- Authentication: none
- Credential rule: Never inspect or expose credential/session stores, or copy/migrate private archives and app state. Requested bounded archive/content reads through the supported tool are allowed; Agent OS never imports the underlying state.

## Preflight

- `rea --version`
- `rea --help`
- `rea capabilities --json`

## Freshness

Verify installed help and provider capabilities; inspect current target bytes and retain Evidence digests and limitations.

## Bounded reads and freshness operations

Archive sync may update local output and follows the declared freshness policy.

- `rea inspect-artifact /absolute/path/to/artifact --json`
- `rea analyze-javascript-application /absolute/path/to/app --source-path relative/file.js --json`
- `rea inspect-macho /absolute/path/to/binary --json (macOS)`

## Guarded writes

- Local Evidence export/extraction only to an exact task-owned destination
- Target execution, runtime attachment, debugger/Frida scripts, UI/browser scenarios, adb actions, patching and annotation require task authority for the exact target and effects
- Setup, MCP registration, provider installation, update and uninstall are separate requested maintenance actions

Start with scoped static inspection. Runtime execution, attachment, instrumentation, UI/device actions and writes require task authority for the exact target and effects. Never inspect credential/session stores, bypass licensing or weaken Focus Protection.

## Limitations

Static inspection is available without Hopper/Ghidra/IDA; deep decompilation needs a configured provider. Node ^22.23.4, ^24.22.1 or >=26.12.1 is required. Platform and optional-provider support varies; npm may leave optional Frida install scripts disabled. CLI-only use does not require upstream skill or MCP registration readiness.

## Troubleshooting

Inspect the named command's --help and rea capabilities --json. Use scoped rea doctor --target /absolute/path when useful; audit-wide doctor also checks optional engines and unconfigured clients. Keep missing capabilities explicit and do not install providers or change accounts implicitly.

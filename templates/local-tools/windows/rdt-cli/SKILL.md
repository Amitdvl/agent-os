---
name: rdt-cli
description: Reddit browsing, search, exports, account reads, and explicit interactions.
install_source: git:https://github.com/public-clis/rdt-cli.git
source_pin: 5e4fb3720d5c174e976cd425ccc3b879d52cac66
---

# rdt-cli

This managed template routes Agent OS to the upstream `rdt` binary after the user has deliberately installed it. Binary presence does not prove authentication. Read sibling `routing.md` before operation for declared workflow, freshness and write safeguards. Verify examples against the installed command help before relying on flags.

## Setup and configuration

Install only through the reviewed source plan. Configuration path: <tool-owned browser-session state>. This is a placeholder for the new user's user-owned data root; authentication is never copied.

## Tool-specific workflow

Keep requests bounded and sequential; short indexes require a fresh listing. Exports use task-local paths and interactions require exact target/text.

## Data and authentication

- Data root: <tool-owned browser-session state>
- Authentication: browser-session
- Credential rule: Never inspect, print, copy, or migrate credentials, sessions, archives, browser state, or private app state.

## Preflight

- `rdt --help`

## Freshness

Use bounded sequential requests and structured output.

## Safe reads

- `rdt search <query> --json --max 20`

## Guarded writes

- Comment, vote, save, subscribe, or account changes only with exact target/action

Never inspect browser cookies; interactions require exact target/action.

## Limitations

Browser credentials are opaque and must never be inspected.

## Troubleshooting

Connect the user's own supported browser session manually.

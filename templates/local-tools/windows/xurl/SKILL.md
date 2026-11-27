---
name: xurl
description: Authenticated X API transport and guarded live actions.
install_source: npm:@xdevplatform/xurl
source_pin: 1.3.1
---

# xurl

This managed template routes Agent OS to the upstream `xurl` binary after the user has deliberately installed it. Binary presence does not prove authentication. Read sibling `routing.md` before operation for declared workflow, freshness and write safeguards. Verify examples against the installed command help before relying on flags.

## Setup and configuration

Install only through the reviewed source plan. Configuration path: <tool-owned X API configuration>. This is a placeholder for the new user's user-owned data root; authentication is never copied.

## Tool-specific workflow

Check auth without inline values or verbose mode. API mutations, DMs, media, and app actions are exact-intent writes.

## Data and authentication

- Data root: <tool-owned X API configuration>
- Authentication: human-login
- Credential rule: Never inspect, print, copy, or migrate credentials, sessions, archives, browser state, or private app state.

## Preflight

- `xurl --help`

## Freshness

Check auth status before live API work.

## Safe reads

- `xurl --help`

## Guarded writes

- Any authenticated action only with exact target/content

Never inspect credential storage or use verbose auth; no inline secrets.

## Limitations

OAuth configuration is user-owned; never use inline credentials or verbose auth output.

## Troubleshooting

Complete the supported OAuth setup locally.

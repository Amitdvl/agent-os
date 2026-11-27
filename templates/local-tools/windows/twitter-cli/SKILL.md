---
name: twitter-cli
description: Live X timelines, search, bookmarks, profiles, and guarded account actions.
install_source: python-package:twitter-cli
source_pin: 0.8.5-audited
---

# twitter-cli

This managed template routes Agent OS to the upstream `twitter` binary after the user has deliberately installed it. Binary presence does not prove authentication. Read sibling `routing.md` before operation for declared workflow, freshness and write safeguards. Verify examples against the installed command help before relying on flags.

## Setup and configuration

Install only through the reviewed source plan. Configuration path: <tool-owned browser-session state>. This is a placeholder for the new user's user-owned data root; authentication is never copied.

## Tool-specific workflow

Prefer Birdclaw for history. Use bounded YAML/JSON and never verbose diagnostics; verify requested live writes with narrow reads.

## Data and authentication

- Data root: <tool-owned browser-session state>
- Authentication: browser-session
- Credential rule: Never inspect, print, copy, or migrate credentials, sessions, archives, browser state, or private app state.

## Preflight

- `twitter --help`

## Freshness

Use for current state; prefer local Birdclaw archives for historical analysis.

## Safe reads

- `twitter search <query> --json --max 20`

## Guarded writes

- Post/reply/quote/delete/like/follow only with exact target and content

Avoid verbose auth output; require exact target/content for writes.

## Limitations

Use Birdclaw for historical archive work; do not print auth diagnostics.

## Troubleshooting

Connect a user-owned browser session through the tool's documented flow.

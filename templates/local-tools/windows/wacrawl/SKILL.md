---
name: wacrawl
description: Read-only WhatsApp Desktop archive sync/search.
install_source: homebrew:wacrawl
source_pin: 0.3.1-audited
---

# wacrawl

This managed template routes Agent OS to the upstream `wacrawl` binary after the user has deliberately installed it. Binary presence does not prove authentication. Read sibling `routing.md` before operation for declared workflow, freshness and write safeguards. Verify examples against the installed command help before relying on flags.

## Setup and configuration

Install only through the reviewed source plan. Configuration path: <WhatsApp Desktop local archive>. This is a placeholder for the new user's user-owned data root; authentication is never copied.

## Tool-specific workflow

Read-only archive tooling: sync before answers; never write into the app container or expose archive/backup data.

## Data and authentication

- Data root: <WhatsApp Desktop local archive>
- Authentication: local-archive
- Credential rule: Never inspect, print, copy, or migrate credentials, sessions, archives, browser state, or private app state.

## Preflight

- `wacrawl sync`

## Freshness

Sync before answers from archive data unless the user opts out.

## Safe reads

- `wacrawl sync`
- `wacrawl search <query>`

## Guarded writes

- None: this integration is archive read-only

Never mutate WhatsApp or expose raw archives/private message text unnecessarily.

## Limitations

Sync before answering unless the user opts out or asks only about setup.

## Troubleshooting

Install WhatsApp Desktop and let the user establish their own archive.

---
name: obsidian
description: Obsidian vault search, links, reads, and explicit note edits.
install_source: manual:obsidian CLI
source_pin: manual-unresolved
---

# obsidian

This managed template routes Agent OS to the upstream `obsidian` binary after the user has deliberately installed it. Binary presence does not prove authentication. Read sibling `routing.md` before operation for declared workflow, freshness and write safeguards. Verify examples against the installed command help before relying on flags.

## Setup and configuration

Install only through the reviewed source plan. Configuration path: <configured user-owned Obsidian vault>. This is a placeholder for the new user's user-owned data root; authentication is never copied.

## Tool-specific workflow

Configured vault paths are user-owned. Search/read/backlinks are reads; create, append, rename, move, and delete are exact-target writes.

## Data and authentication

- Data root: <configured user-owned Obsidian vault>
- Authentication: none
- Credential rule: Never inspect, print, copy, or migrate credentials, sessions, archives, browser state, or private app state.

## Preflight

- `obsidian --help`

## Freshness

Use the configured vault as the source of truth.

## Safe reads

- `obsidian search <query>`
- `obsidian read <note>`

## Guarded writes

- Specific create/edit/append only after an explicit note target

Treat the vault read-only unless a specific edit is requested.

## Limitations

The vault is read-only by default and its contents are never migrated by Agent OS.

## Troubleshooting

Set the non-secret vault path in Agent OS config after the user chooses one.

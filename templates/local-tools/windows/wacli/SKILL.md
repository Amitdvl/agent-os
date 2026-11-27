---
name: wacli
description: WhatsApp linked-device live reads and writes.
install_source: homebrew:wacli
source_pin: 0.11.2-audited
---

# wacli

This managed template routes Agent OS to the upstream `wacli` binary after the user has deliberately installed it. Binary presence does not prove authentication. Read sibling `routing.md` before operation for declared workflow, freshness and write safeguards. Verify examples against the installed command help before relying on flags.

## Setup and configuration

Install only through the reviewed source plan. Configuration path: <tool-owned WhatsApp linked-device state>. This is a placeholder for the new user's user-owned data root; authentication is never copied.

## Tool-specific workflow

Use JSON and --read-only for exploration. Sends, reactions, account/group/channel and state mutations need exact intent.

## Data and authentication

- Data root: <tool-owned WhatsApp linked-device state>
- Authentication: human-login
- Credential rule: Never inspect, print, copy, or migrate credentials, sessions, archives, browser state, or private app state.

## Preflight

- `wacli --help`

## Freshness

Use current linked-device state for live tasks.

## Safe reads

- `wacli status`

## Guarded writes

- Send, reaction, archive, pin, group/channel, or account mutation only with exact target/action

Sends and account/group mutations require exact target and content/action.

## Limitations

Linked-device sessions are user-owned and must never be read from disk.

## Troubleshooting

Link the user's own device through the supported interactive flow.

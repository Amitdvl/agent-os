---
name: youtube
description: YouTube metadata inspection and explicit Watch Later saves through an existing OpenCLI browser session.
install_source: agent-os-template:templates/local-tools/youtube
source_pin: 1.0.0
---

# youtube

This managed template routes Agent OS to the upstream `youtube` binary after the user has deliberately installed it. Binary presence does not prove authentication. Read sibling `routing.md` before operation for declared workflow, freshness and write safeguards. Verify examples against the installed command help before relying on flags.

## Setup and configuration

Install only through the reviewed source plan. Configuration path: <no local data; existing OpenCLI browser session>. This is a placeholder for the new user's user-owned data root; authentication is never copied.

## Tool-specific workflow

Use yt-dlp only for metadata; use the wrapper only for explicit Watch Later saves. Require --yes for non-interactive writes and report success only after the checkbox is selected.

## Data and authentication

- Data root: <no local data; existing OpenCLI browser session>
- Authentication: browser-session
- Credential rule: Never inspect, print, copy, or migrate credentials, sessions, archives, browser state, or private app state.

## Preflight

- `youtube --help`
- `opencli doctor`

## Freshness

Run OpenCLI doctor immediately before browser-backed saves and inspect the submitted YouTube URL with yt-dlp when metadata is needed.

## Safe reads

- `youtube inspect <single-YouTube-url>`
- `youtube watch-later --limit 20`

## Guarded writes

- youtube save <single-YouTube-url> --yes only with exact user intent

Never inspect cookies or session files; Watch Later saves require the exact URL, explicit user intent, and --yes; report success only after the selected state is verified.

## Limitations

The built-in Watch Later list is browser-only; this wrapper never reads cookies or session files.

## Troubleshooting

Build the reviewed local wrapper, enable the OpenCLI Browser Bridge, and sign into YouTube in the selected user-owned browser profile.

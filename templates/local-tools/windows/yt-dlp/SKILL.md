---
name: yt-dlp
description: Public-media metadata/subtitles and explicitly authorized bounded downloads.
install_source: homebrew:yt-dlp
source_pin: 2026.7.4-audited
---

# yt-dlp

This managed template routes Agent OS to the upstream `yt-dlp` binary after the user has deliberately installed it. Binary presence does not prove authentication. Read sibling `routing.md` before operation for declared workflow, freshness and write safeguards. Verify examples against the installed command help before relying on flags.

## Setup and configuration

Install only through the reviewed source plan. Configuration path: <user-selected download destination>. This is a placeholder for the new user's user-owned data root; authentication is never copied.

## Tool-specific workflow

Inspect one public URL with --no-playlist. Every output needs source, scope, and destination; never use cookies or bypasses.

## Data and authentication

- Data root: <user-selected download destination>
- Authentication: none
- Credential rule: Never inspect, print, copy, or migrate credentials, sessions, archives, browser state, or private app state.

## Preflight

- `yt-dlp --version`

## Freshness

Inspect public metadata only when requested; no background or bulk retrieval.

## Safe reads

- `yt-dlp --no-playlist --skip-download <single-public-url>`

## Guarded writes

- A single authorized --no-playlist download to an explicit destination

No cookies, login, proxy, geo-bypass, or unauthorized downloads.

## Limitations

No cookies, login, proxy, geo-bypass, background, or bulk retrieval.

## Troubleshooting

Install from a reviewed source and use only public, authorized media.

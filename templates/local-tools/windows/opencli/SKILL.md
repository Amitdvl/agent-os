---
name: opencli
description: Browser-backed website adapters, including authenticated X bookmark-folder research, and Browser Bridge automation.
install_source: npm:@jackwener/opencli
source_pin: 1.8.6
---

# opencli

This managed template routes Agent OS to the upstream `opencli` binary after the user has deliberately installed it. Binary presence does not prove authentication. Read sibling `routing.md` before operation for declared workflow, freshness and write safeguards. Verify examples against the installed command help before relying on flags.

## Setup and configuration

Install only through the reviewed source plan. Configuration path: <tool-owned browser bridge state>. This is a placeholder for the new user's user-owned data root; authentication is never copied.

## Tool-specific workflow

Run doctor/profile list; browser commands operate on a selected logged-in profile and extensions are manual checkpoints. For a named X bookmark folder, list folders, match the requested name, then fetch that folder. If the authenticated folder index returns X's bookmarkFoldersSlice 404, mine `opencli twitter bookmarks --limit 1000 -f json` instead and explicitly label the result corpus-wide rather than folder-attributed; never inspect cookies, storage, or traces to bypass the failure.

## Data and authentication

- Data root: <tool-owned browser bridge state>
- Authentication: browser-session
- Credential rule: Never inspect, print, copy, or migrate credentials, sessions, archives, browser state, or private app state.

## Preflight

- `opencli doctor`
- `opencli profile list`

## Freshness

Run doctor before browser-backed work and list profiles when profile choice matters. For named X bookmark folders, use the folder adapter first; if X returns its folder-index 404, mine OpenCLI's current bookmark corpus and label it as corpus-wide.

## Safe reads

- `opencli doctor`
- `opencli twitter bookmark-folders -f json`
- `opencli twitter bookmark-folder <folder-id> --limit 1000 -f json`
- `opencli twitter bookmarks --limit 1000 -f json (only when the authenticated folder index fails; label results corpus-wide)`

## Guarded writes

- Browser/UI mutation only with exact target and action

Never inspect cookies, session storage, or traces to obtain a folder ID; browser/account writes require exact intent.

## Limitations

Cookies, browser profiles, extension permissions, and traces are never inspected or copied. Do not invent a bookmark-folder ID when X returns a folder-index error.

## Troubleshooting

Install/enable the supported bridge and select a user-owned browser profile manually.

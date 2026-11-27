---
name: sync-notes
description: Use when the user invokes /sync-notes or explicitly asks to run the configured one-way Apple Notes to Notion sync.
---

# Sync Notes

`/sync-notes` runs the configured Apple Notes to Notion sync once.

1. Read `~/.config/agent-os/notebridge-sync.path`. It must contain one absolute
   path to the machine's existing executable named `notebridge-sync`. If the
   binding is missing or invalid, report the missing setup. A path supplied in
   the conversation does not replace this binding.
2. Invoke that executable with `--once`. Quote the path as one shell argument.
   Wait for the process to exit. The runner owns the source inventory, archive
   identity, live duplicate checks, locking, and scoped credentials.
3. Report the counts from that run's summary, including held, failed, or missing
   notes when present. Only a successful exit with a valid summary establishes
   completion. If the process exits unsuccessfully or returns no summary,
   explain the observed blocker without printing credentials or note content.

The invocation authorizes a one-time sync to the bound archive. Scheduling,
page deletion, and choosing a different archive require separate instructions.
The local path binding and any local scheduling configuration stay on the Mac.

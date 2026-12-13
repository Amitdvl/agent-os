# Before expensive parallel work

Measure on the host that will run the work. Take a short window before starting
a large batch, after cleanup and before retrying a pressure refusal.

```sh
agent-os memory --samples 3 --interval-ms 1000
agent-os memory --samples 2 --json
```

The command is read-only and exits after 1–10 samples (default 1). The delay
between collections is 100–2000 ms (default 500). There is no resident monitor,
automatic retry, process control or upload. Keep output local. Even executable
basenames can reveal which applications are in use.

## Decide whether to add parallel work

- **Windows** checks physical availability and system commit separately. Supply
  the actual positive MiB thresholds from the project's current gate using
  `--min-available-mib` and `--min-commit-mib`. Free RAM can look healthy even
  when additional commitments are unsafe. The smallest reading of each
  counter in the window matters. Process private bytes help locate costs.
  They do not sum to the system commit charge.
- **macOS** checks pressure, pages occupied by the compressor and swap usage.
  Use at least two samples to detect increasing cumulative swapouts. Existing
  swap use can remain after pressure ends. RSS can count shared pages more than
  once. Neither an RSS sum nor free pages measure remaining capacity.
- **Exit 0** means observation only, or that the requested Windows floors held.
  No reading promises a workload will fit. Use a measured peak for matching
  inputs, allow for existing reservations and launcher overhead, and recheck
  the real gate immediately before launch.
- **Exit 75** means defer additional load. A requested floor failed, pressure
  was elevated or swapouts increased. **Exit 2** means unknown, including
  missing counters, invalid options, Windows floors on macOS or a counter
  reset. Check native tools before adding parallel work. Preserve useful
  low-cost work where the project permits it.

## Find recurring costs

1. Look for repeated servers, browser trees, build workers and Git processes.
   The last sample lists the largest groups plus selected tools. On Windows
   the XcodeBuildMCP label includes Node processes matching the tool name,
   including launchers. On Mac the collector uses kernel names because
   process titles can include arguments. It labels Node and npm matches
   from a private PID lookup, named helpers and their direct Node children.
   Kernel names can be truncated and a helper may start or exit mid-sample.
   These are clues. Confirm executable,
   parent chain, start time, task ownership, children and current activity
   locally. Protect private arguments, unsaved work and other sessions.
2. Reuse an owned server where the protocol allows it. For a returning helper,
   check all installed catalog copies, the effective plugin and server settings
   and which profile launches it. Verify again after a fresh session. Follow
   the recovery scope below before intervening.
3. For a single Git checkout prefer `git rev-parse --git-common-dir` or
   `git branch --show-current` when sufficient. Serialize large
   `git worktree list --porcelain -z` calls. Share one fresh inventory for
   an unchanged batch. Never remove a checkout based on its age or count.
4. Release finished task-owned workers and services, verify their descendants
   retired, and measure again. Stagger jobs or use a qualified smaller
   configuration preserving coverage, limits and evidence. Keep the original
   refusal separate from a run that actually launched. Record peaks, waits,
   exit status, cleanup and retry outcomes. A snapshot can miss short bursts.

## Standing recovery permission

On this owner's Windows and Mac hosts, handle repeat memory incidents without
asking for the same permission again. This covers verified idle Codex helpers
across chats and reversible local suppression of recurring unused helpers.
It is permission for an agent to act during the task. It installs no watchdog.

1. Confirm material cost and the exact executable, owner, ancestry and birth.
   Check activity across samples, including CPU, I/O, child work and pending
   requests. Coordinate with relevant chats if usage is unclear. Quiet counters
   alone cannot establish that a helper is unused. Skip anything uncertain.
2. If an unused server such as XcodeBuildMCP keeps returning, prefer the
   narrowest supported server override in the affected local profile. Preserve
   unrelated settings and record how to restore only that preference. Leave
   account state, other profiles, protective tools and active work alone.
3. Allow natural exit first. Revalidate each remaining idle instance immediately
   before stopping it. Never kill by process name, a stale PID or a group count.
   Verify the actual process identities retired. Remeasure, check the live
   server state and report the action, limits and rollback. A remote catalog
   may still advertise an installation after a local server is disabled.

User applications, unrelated processes, account preferences, machine-wide
memory settings and changes beyond this scope still need specific authority.
Honor narrower instructions and revocations.

See [Windows performance counters](https://learn.microsoft.com/windows/win32/api/psapi/ns-psapi-performance_information),
[Mac memory pressure](https://support.apple.com/en-nz/guide/activity-monitor/actmntr1004/10.14/mac/15.0)
and [Git worktree management](https://git-scm.com/docs/git-worktree).

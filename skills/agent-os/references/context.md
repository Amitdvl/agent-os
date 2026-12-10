# Project context commands

Use a registered tool's exact source query first. The shared `agent-os context` CLI works from a project root on Codex, Claude Code, or another host with a shell. If necessary, invoke the user-local `.local/bin/agent-os` launcher (`agent-os.cmd` on Windows). A read-only stdio MCP interface exposes the project views under a fixed root.

| Decision | Command after `agent-os context` |
| --- | --- |
| Discover instructions, manifests and repo-owned workflow names | `project`, then `project --route verification` when advertised |
| Read a UTF-8 byte range | `file --path README.md --offset 0 --limit 4096` (4–8192 bytes). Continue at returned `next` with the same `snapshot` in `--at`. An invalid limit returns the bound and snapshot-bearing retry options; it never clips silently. |
| Read an exact line range | `lines --path README.md --from 12 --limit 8`. Pass the returned snapshot via `--at` on continuation. |
| Get only relevant JSON fields | `json --path package.json --field /scripts/test`. Resolve a row with `--pointer /rows --key /id --id 42` and repeated `--field` pointers. String IDs use JSON string syntax. |
| Inspect tracked files, current status or changed line counts | `git --mode files --path src --limit 20`; `git --mode status`; `git --mode changes --base COMMIT --path src`. Retain the page digest when paging and restart on change. |
| Resume a worker | Prefer the host's notification or changed-status cursor. For a saved response use `worker --path response.json`, then repeat with `--after CURSOR`. Add `--thread-id ID --turn-id ID` to verify a known target. This file-change cursor is separate from native turn/item paging cursors. Open exact evidence for acceptance. |
| Record an expensive verification | Use `capture` with the actual executable, arguments, material inputs and an explicit private store. Run `accept` with the project gate manifest. Use `inspect` for the failure and `reuse` for applicability. |
| Reopen a question or failure | Use `search` for a finite literal search, `reconcile` when a dependency changes, and `preflight` for the distinguishing prerequisite. |
| Check action target and readback | `action` simulates or operates only on the explicitly supported local target. Other actions use the registered native tool under its existing authority and freshness rules. |

A project may supply `.agent-context.json` with version 1 and named routes, each declaring arrays of `instructions`, `commands`, `inputs` and `rules`. The project view returns these data without executing them. Keep machine paths, private evidence and runtime state outside the manifest. Projects with ordinary manifests already support discovery and all generic views.

For a restart, store an explicit task artifact with `checkpoint save --store DIR --id ID --after N --input FILE`. JSON fields are `stage` (active, blocked, ready or accepted), `owner`, `revision`, `next`, `proof` and `open`. The last two are arrays of references and gaps. Use generation 0 to start and `checkpoint show` for the latest. A stale writer must reread before saving. Checkpoints report the owner's decision. Revalidate source and acceptance receipts where relevant.

Keep stable instructions, tool names and descriptions across turns. Put volatile IDs, task results and cursors in the current request or explicit checkpoint. Read project instructions in full. Widen a view when a decision needs missing detail. The repository's `docs/context-evidence.md`, `docs/context-evaluation.md` and `docs/context-efficiency.md` cover gate manifests, matched measurements and host setup.

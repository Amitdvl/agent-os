# Bounded context and worker status

For an already short, complete result, read it directly. For a large result,
return the smallest decisive evidence with a stable reference. For failed work,
include the first failing item, exit or signal, and a continuation for all
remaining failures.

Filter before returning data to the model. Select relevant JSON fields, file
ranges, search matches and actionable test failures. Use code for deterministic
filtering, joins, counts and data transfer; do not print intermediate payloads
merely to move them. Keep the complete evidence in the original system or an
explicit task artifact. State any omission and how to retrieve it.

These are presentation bounds, not task, execution or token budgets. Preserve
true exit status, decisive errors, provenance and attribution. Do not truncate
skill instructions, required acceptance evidence, explicitly requested full or
verbatim material, or action-critical paths, revisions, commands, limits and
authorization. Retrieve those separately when a concise view is insufficient.
Do not use output filtering to hide failure or claim completion.

## Worker retrieval

Dispatch with a sufficient fresh-context package, not a transcript by default;
see [delegation.md](delegation.md). Preserve decisive facts, labeled hypotheses,
relevant failed attempts and exact source state. Fetch history when it resolves a
specific missing dependency or uncertainty; do not repeatedly reread known turns.

Use completion notifications and supported cursor-aware waits. Batch changed
status at meaningful handoffs, blockers and integration checkpoints; do not poll
unchanged workers on a fixed interval. A thread listing is discovery, not a
message-history review. Start a targeted Codex App `read_thread` with `turnLimit: 1`,
`includeOutputs: false`, a question-appropriate `itemLimit` (1–100) and a modest
`maxOutputCharsPerItem`. Item count and per-item text limits are separate; neither
is a total response byte guarantee. `page.nextCursor` pages older turns. Each
turn's `nextItemCursor` pages older items in that turn: pass it as `itemCursor`
instead of the turn cursor. The continuation has top-level `threadId`, `turnId`,
`items` and `nextItemCursor`. Preserve each exact cursor with its thread/turn
identity. Do not invent an afterRevision parameter for this tool.

Project the result inside the orchestration call before printing it. With the
Node REPL, import `workerStatus` from the installed sibling
`scripts/worker-status.mjs`, pass the connector result and print the returned
object. Outside that runtime, the same helper can read saved JSON:

```text
node <orchestration>/scripts/worker-status.mjs <task-result.json>
```

For a known continuation target, pass `expectedThreadId` and `expectedTurnId` to
the export, or `--thread-id ID --turn-id ID` to the CLI. These checks reject a
wrong saved response; the helper cannot infer the original request from an opaque
cursor. Direct initial/continuation JSON and MCP wrappers are supported.
`threads[].page.nextCursor` stays separate from `threads[].itemPages`, which
retains each turn ID, item count, continuation flag and exact next item cursor.
Counts cover provided items only. `coverage.uninspectedHistory` marks pending
pages and the newer items outside an older continuation; `historyUnknown` marks
legacy/unspecified pagination. A null item cursor closes only that page's older
direction, not the entire thread. The helper does not accumulate separate calls.
Unknown/unparsed wrapper blocks also leave history unknown. A requested turn
missing from an empty result fails rather than silently verifying its identity.
Use disjoint retained pages if summing counts; duplicate or overlapping pages
inside one projection fail instead of double-counting. Do not combine changed
turn snapshots into a purported complete history.

`firstFailure` identifies the first failed item in supplied block order, newest
turn first and original item order within a turn. Indices are zero-based.
For MCP, parse `content[blockIndex].text` first. Use `turns[turnIndex].items[itemIndex]`
or the continuation's top-level `items[itemIndex]`. A null command exit means
unknown. Inspect the exact source for missing exits, ambiguous signals and
wrapper or turn errors. Pass `nextFailureOffset` as `failureOffset` or
`--failure-offset N` on the **same retained snapshot** until null. Offsets
are local positions. They do not validate freshness. If the saved response
changes (check the `agent-os context worker` cursor), restart at zero.
Continue through outstanding item and turn cursors separately.

Keep raw responses inside the execution layer or an explicit local task artifact,
not in the model-visible transcript. The helper is triage only: identity, status,
recent message previews, cursor and omission counts. It is not an evidence check.
If errors, omissions or uncertainty matter, retrieve the relevant exact items.
For integration or acceptance, inspect the actual diff, source revision, checks,
limits and unresolved findings. Never accept a worker solely from this summary.

## Measurement

Compare identical task state and acceptance criteria. Count all worker usage,
cached and uncached input separately, output including its reasoning subset,
model calls, tool-result volume, latency, failures and rework. Label character
reductions as presentation savings, not measured token or allowance savings.
Avoid arbitrary compaction or model changes in the same experiment. Include
integration work and rejected candidates; measure cost per accepted outcome,
not per worker message or apparently successful local check. Compare supported
model/effort choices only within host restrictions, with the same required
evidence and review; do not infer allowance savings from cached-input volume.

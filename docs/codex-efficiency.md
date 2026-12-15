# Finite Codex efficiency checks

Run the commands from the reviewed Agent OS checkout. They do not install
anything or change routing, speed, chat state, approvals or schedules. Keep
private evidence outside Git. Do not send transcripts, provider records,
machine paths or identity mappings to another host. Use a local terminal
on each authorized host. Linux CI can run the portable Node tests with
synthetic fixtures without any account access.

## Start or resume one objective

Use the [project view](project-efficiency.md) to resolve the current checkout,
its default branch, dirty paths, existing verification instructions and runtime.
For just one known fact, prefer its exact native lookup. Read binding instructions.
Use the existing checkpoint show/save generation protocol for costly handoffs.
Verify the linked revision, actual working copy, material and runtime identity,
open questions, failed attempts and full evidence before adopting a checkpoint.
Preserve unfinished causal investigations with their current owner. When a new
outcome is independent, compare reconstruction against carrying the prior context.

Run `node scripts/thread-economics.mjs PLAN.json` on a private estimate like this:

```json
{
  "model":"gpt-6.1-sol","remainingCalls":3,"independent":true,"verifiedHandoff":true,
  "carry":{"setup":{"uncachedInput":0,"cachedInput":0,"output":0},
           "perCall":{"uncachedInput":500,"cachedInput":400000,"output":200}},
  "fresh":{"setup":{"uncachedInput":25000,"cachedInput":0,"output":0},
           "perCall":{"uncachedInput":500,"cachedInput":50000,"output":200}}
}
```

Use measured medians from comparable work. Include additional reads, recovery,
review and expected rework. This sensitivity calculation assumes constant marginal
costs and one model. A crossing suggests a trial only. Never automatically reset
at a token count. Keep the human's active assignment, including Sol High for
MikMak, and required independent reviews. Do not change speed without authority.

## Inspect existing local usage

```sh
node bootstrap/cli.mjs context profile --sessions SESSION_DIR --archive ARCHIVE_DIR --from 2026-01-01T00:00:00Z --until 2026-01-08T00:00:00Z
```

Select only the Codex sessions and optional archived_sessions directories. The
UTC interval includes the start and excludes the end. Each selected JSONL file
is read up to its size on opening. Use stable, complete snapshots for comparisons.
The command reads private lines locally. It never writes a database or starts
a collector. Malformed data, duplicated response IDs or wrong thread IDs fail
the invocation. Use disjoint session sources. A growing or truncated file may
require a fresh read. No claim is made about absent sessions.

The compact result shows totals, coverage and up to three rows per group. Add
`--detail` for every thread, root turn, child, model, route, starting directory
and context bucket. Groups overlap. Parent IDs are shown where recorded.
Aliases are deterministic truncated SHA-256 values, not anonymous identifiers.
A project key identifies one starting path, so multiple worktrees can belong
to one project. Tool repetition compares successive call argument hashes within
a file, including waits. It does not prove wasted work. Inspect outliers
above both twice the median and the median plus six median absolute deviations
(minimum ten priced observations). Check task difficulty, aborted work, cache
fraction, first/last and peak input, material changes and acceptance before acting.
Context bands start at 0, 64k, 160k and 300k input tokens. The phase view assigns
the first observed response per file first, then three responses after compaction,
then model changes. These are associations only.

Only token_usage_record.usage deltas are charged. Reasoning is already in output.
The model falls back to the last turn context when absent. Inspect fallback and
conflict counts before comparing assignments. Speed is unknown unless a recognized
tier is recorded. [Published pricing](https://learn.chatgpt.com/docs/pricing)
is pinned in codex-pricing.mjs. All costs are Standard credit equivalents,
including for accelerated or unknown speeds. Unknown prices propagate null.
Never infer actual allowance, historical billing or permission from these numbers.

## Count successful delivery

Optionally pass `--ledger FILE` with a private array of disjoint root aliases
from the detailed report. Include rejected work, abandoned starts, retries,
integration and independent review, each exactly once. A root turn can span
workers. Do not charge it again as a separate child. Use an independently
checked acceptance receipt for each outcome, including evidence of rejection.

```json
[{"id":"case-a","roots":["000000000000000000000001"],"accepted":true,"proof":"checked-receipt-id"}]
```

The ledger records the reviewer's attestation. It cannot authenticate a proof or
detect all missing attempts. Unlinked usage, observed partial roots, unsupported
files, missing or inconsistent cumulative counters, missing rates or no accepted
outcomes withhold cost per acceptance. Even a complete join only covers supplied
evidence. Reject comparisons with unknown scope. Keep earlier failed attempts
in the numerator. For resumed CLI totals see [receipt handling](context-evaluation.md).

## Decide whether to change a workflow

Use [matched outcome comparison](outcome-comparison.md) for controlled trials.
A Standard-equivalent result alone cannot select a premium speed. Require
attributable account evidence for quota claims. Review performance separately
by host, task class and cache condition. Recheck combined changes before rollout.

- Use the existing verification route to reject stale receipts, show skips and
  recover the first failure. Keep complete logs. A compact summary is never a gate.
- Keep one owner for sequential work. Use fresh workers for independently testable
  outcomes and required reviews. Send changed evidence through existing cursor-aware
  worker views. Preserve prior findings and review the integrated result.
- Check selected tool readiness before loading its full contract. Read only the
  needed plugin or MCP interface. Keep auth and freshness checks with that tool.
- For scheduled work, distinguish actual executions from nominal cadence. Count
  unchanged wakes and missed exceptions before changing scheduling. Keep an
  exception path and manual recovery. Never modify account or job state from
  an analysis command.

## Review a routing decision

Check the current assignment at start, dispatch, resume and scheduled execution.
Compare observed settings with the instruction that actually controls this work.
An automation file proves a declaration only. Preserve pauses and stricter
assignments. Never infer a completed run from the presence of a definition.

Coordinate with an existing owner when a decision depends on its current
evidence or changes. Request the missing fact once and verify source identity.
For example, ask for a failed receipt before repeating an expensive check.
Send a fresh reviewer the constraints, source and decisive failures. Keep a
continuing worker for corrections. Use a history fork only for indispensable
continuity with compatible inherited settings. Independent review and lead
acceptance remain separate gates.

A duplicate session header invalidates the whole profile. Diagnostic ordinals
are one-based within that invocation and include at most five examples. They
are not stable file IDs. Investigate the source without silently subtracting,
merging or skipping records. Do not report savings from partial totals.

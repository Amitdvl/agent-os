# Matched context evaluation

`node scripts/context-evaluation.mjs --fixtures` emits a JSON report from a **deterministic replay**, not live agents or measured provider usage. It exercises matched code/test, research, simulated action and long handoff cases, including stale, wrong, noisy and late observations. Its synthetic numbers demonstrate accounting only; they do not establish a performance improvement, quota use, cost, or general result.

For measured adapters, write a UTF-8 JSON file and run `node scripts/context-evaluation.mjs --input path/to/measurements.json`. Exit status is nonzero for invalid or unmatched input. The CLI prints only whitelisted metadata and aggregates, never prompt, source, tool output, or extra input properties. Keep the input and supporting evidence in a private task-local location. Choose opaque identifiers that contain no personal or private information; identifiers appear in the report. Do not send secrets into the evaluator.

An adapter may construct the version 1 input shape illustrated by `fixtures()` exported from the script. The top level has `version`, `mode` (`measured` or `deterministic-replay`) and `cases`. Every case has a unique opaque `id`, `kind`, `state` and `criteria`, plus `baseline` and `candidate` runs. The run's `state` and `criteria` must exactly equal the case values. An external runner must establish that these identifiers represent the same starting state, task, and acceptance criteria, and retain private evidence for independent verification. Equality of labels alone does not prove a match. Run order and environmental variation should be controlled and reported with the experiment; repeated trials are needed before drawing conclusions.

Each run has:

- `host`: an opaque non-sensitive host identifier; it is included in the report.
- `wallLatencyMs`: elapsed end-to-end integer milliseconds for that run, including integration and review.
- `checks`: four independently observed booleans `fresh`, `correct`, `signalPreserved` and `onTime`; and `failures`, an array drawn from `stale`, `wrong`, `noisy`, `late`. Each false check must have its corresponding failure, and a true check must not. Acceptance requires all four checks and no failures. Observations are supplied by the adapter and are not independently verified by this script; the adapter must test the task's real acceptance criteria, including simulated action safety and outcome. Failure to collect evidence is not success.
- `actors`: a nonempty array with a unique opaque `id` per actor, including the lead, all workers, reviewers and integration actors. Each has nonnegative safe integers `calls`, `retries`, `visibleBytes`, `latencyMs` and `rework`. Retries are included in calls, not added again. Measure model-visible text with UTF-8 byte length at the actual boundary, including all relevant calls and actors; this is not a token estimate. `latencyMs` is summed actor time and may overlap; wall time is separately reported. Define and apply the same rework counting unit across arms.
- Optional actor `usage`, only when actually supplied by the provider, with nonnegative integer fields `uncachedInput`, `cachedInput`, `output`, and `reasoning` (or null when the provider does not report reasoning). Normalize provider definitions first: reasoning is included in output and must not exceed it. Do not infer missing provider counters or mix incompatible definitions. Missing usage is omitted, not zero usage. `usageActors`, `reasoningActors`, and `actorCount` show coverage; usage totals represent reporting actors only and are not complete when these differ. No provider usage is collected by this script.

The report contains case-level acceptance, failures, actor aggregates and arm totals. It adds wall time across runs, not across concurrent actors. Output tokens already include reasoning tokens, so reasoning is a diagnostic subset rather than another quantity to add. Cases with missing or contradictory observations, mismatched state/criteria, invalid numbers, duplicate actors or impossible usage fail validation. The report does not copy input `state`, `criteria`, or unknown fields, but its case IDs and metrics remain metadata that may still be sensitive.

## Optional Codex exec usage extraction

For an experiment using `codex exec --json`, save stdout for one invocation
in a private task-local JSONL file. Capture stderr and the process exit status
separately. After a successful exit, run
`node scripts/context-evaluation.mjs --codex-exec-receipt FILE`. The command
prints the normalized counters in the receipt. A resumed invocation can report
cumulative thread totals. Do not sum it with earlier receipts. When per-response
records establish adjacent cumulative totals, add `--after-receipt PRIOR` to
subtract the earlier snapshot of that same thread. Check the delta against
the responses. Neither adjacency nor cumulative semantics can be inferred
from the two files alone. With unknown semantics, withhold attribution. Preserve
unknown reasoning as `null`. Supply model, effort, acceptance evidence, and
any retries or other actors independently when building the comparison input.
The reader rejects failed, incomplete, and concatenated event streams. The
receipt records turn completion. Assess the outcome independently and
keep failed attempts in the experiment's accounting.

## Promoting a global default for savings

Before testing, choose the workflow, metric, and minimum worthwhile improvement.
Compare repeated representative runs with matching starting state and independently
verified acceptance. Include failed attempts, retries, all workers, review and
integration rework. Cover the affected hosts when their behavior differs.
Promote the default for savings only after the observed improvement clears the
chosen threshold and the acceptance checks pass. An experiment can use the
receipt reader and evaluator without enabling continuous measurement.

Use the metric that supports the decision. Bytes can establish a reduction at
the tool boundary. Provider counters can establish token savings. If the claim
concerns credits or subscription quota, use account-side evidence with comparable
usage windows. Record incomplete usage, resets, unrelated activity, and any
conditions that prevent attributing the change to the candidate.

## Local executor trials

The included tests exercise the accounting, UTF-8, privacy projection, mismatch validation and failure cases. `node scripts/context-trials.mjs` (also `node bootstrap/cli.mjs context trials`) runs measured local executor trials using synthetic inputs. Both arms run the same real Node assertion command for the code task, then the baseline reads the full result and the candidate uses the production JSON projector. The research task reads the full article or a production file projection; the action task verifies wrong-target rejection and a correct precondition/readback using a synthetic in-memory target; the handoff detects a failed command and drills down to its actual exit code using the production worker view, with a snapshot-checked JSON fallback when the summary is insufficient. Each arm checks its resulting answer. A late failed command is a successful rejection, not a successful worker outcome. Action effects are simulated, not external writes. Measured request and response JSON envelope bytes include all calls, including any second handoff query; the report records command names, retries, actor time, wall time, rework and source sizes. Local executor timings include the projector's read/parse work and temporary file operations within each run; fixture setup and report serialization are excluded. Times use integer millisecond ceilings per call and are not additive wall-clock measurements. No model, provider, production service, or cross-host workload runs here.

The padded sources deliberately favor selective views, the selected answer is known in advance, each arm runs once in fixed order, the candidate benefits from filesystem cache and the in-process function interface avoids real transport overhead. Actual discovery, errors, retries, actor coordination, full-source drill-down, source-side allocations, and integration costs can erase or reverse savings. A handoff drill-down counts as an extra call and rework when required. Treat this as a functional measurement, not a general estimate or adoption proof. Model/provider comparisons require matched real runs, independent verification and repeated trials under controlled conditions.

## Provider records

For metadata-only provider ingestion an actor may supply `model`, `effort` and `providerRecords` instead of `usage`. Both arms must contain the same actor ID with the same model and effort whenever either declares them. Each record has a unique opaque `id`, `provider` (`codex` or `claude`), and a `usage` object. The Codex adapter accepts integer `input_tokens` (total), `cached_input_tokens` (subset), `output_tokens`, and optional `reasoning_output_tokens` (subset). The Claude adapter accepts integer `input_tokens` (noncached), `cache_read_input_tokens`, `cache_creation_input_tokens`, `output_tokens`, and optional `reasoning_output_tokens`; cache creation is counted as uncached input. These are explicit adapter contracts, not automatic extraction of arbitrary provider logs. Supply normalized, disjoint per-call deltas, never cumulative snapshots, and keep IDs unique across all actors and cases within an arm. Duplicate IDs are rejected; distinct IDs cannot prove records do not overlap. Providers that do not expose a metric must not be represented as reporting zero: omit reasoning, and inspect `reasoningActors` coverage. The report sums usage over reporting actors only and never adds reasoning to output. This mechanism ingests no provider credentials, prompts or session files.

# Comparing Codex outcomes

Run `node scripts/outcome-comparison.mjs --input FILE` from the repository root.
The CLI reads one private UTF-8 JSON file. It starts no agents, collects no
usage, changes no defaults and makes no account requests. Exit 0 means the
recorded comparison cleared its gates, 2 means a gate failed, and 1 means
invalid or unreadable evidence. Keep the report private as it contains opaque
identifiers and model metadata.

Before starting a finite, authorized experiment, freeze a plan with a scope,
representative tasks, material inputs, permissions, independent grader, run
order, cache condition and configurations. Compare one change at a time.
If several settings change, the result applies only to that combination.
Use separate reports for each host and cache condition. Randomize within a
counterbalanced design. Preserve failed starts and abandoned work. Reconcile
all calls to original evidence and verify actual assignment settings before
attesting completeness. A label or a configuration default cannot prove them.

## Input example

This synthetic one-pair example intentionally exits 2 for insufficient evidence.
It demonstrates a disposable thread comparison. Never present sample data as
measurements. For a larger example, see `fixture()` in the
[tests](../tests/outcome-comparison.test.mjs).

```json
{
  "version": 1, "mode": "measured", "plan": "plan1", "host": "h1", "cache": "cold",
  "cases": [{
    "id": "pair1", "task": "read1", "kind": "code-test", "state": "snapshot1",
    "criteria": "grader1", "first": "baseline",
    "baseline": {
      "state": "snapshot1", "criteria": "grader1", "host": "h1", "cache": "cold",
      "evidence": "receipt1", "independent": true, "complete": true, "wallLatencyMs": 1500,
      "checks": {"fresh": true, "correct": true, "signalPreserved": true, "onTime": true},
      "failures": [],
      "controls": {"quality": true, "coverage": true, "autonomy": true, "review": true,
                   "authorized": true, "negativeControls": true},
      "actors": [{
        "id": "lead", "model": "gpt-6.3-astra", "effort": "medium", "speed": "standard",
        "thread": "persistent", "calls": 1, "retries": 0, "visibleBytes": 400,
        "latencyMs": 1400, "rework": 0,
        "providerRecords": [{"id": "call1", "provider": "codex", "phase": "work",
          "status": "completed", "usage": {"input_tokens": 600, "cached_input_tokens": 200, "output_tokens": 30}}]
      }]
    },
    "candidate": {
      "state": "snapshot1", "criteria": "grader1", "host": "h1", "cache": "cold",
      "evidence": "receipt2", "independent": true, "complete": true, "wallLatencyMs": 1200,
      "checks": {"fresh": true, "correct": true, "signalPreserved": true, "onTime": true},
      "failures": [],
      "controls": {"quality": true, "coverage": true, "autonomy": true, "review": true,
                   "authorized": true, "negativeControls": true},
      "actors": [{
        "id": "lead", "model": "gpt-6.3-astra", "effort": "medium", "speed": "standard",
        "thread": "disposable", "calls": 1, "retries": 0, "visibleBytes": 220,
        "latencyMs": 1100, "rework": 0,
        "providerRecords": [{"id": "call2", "provider": "codex", "phase": "work",
          "status": "completed", "usage": {"input_tokens": 420, "cached_input_tokens": 200, "output_tokens": 25}}]
      }]
    }
  }]
}
```

## Evidence contract

Use the [matched evaluator](context-evaluation.md) case kinds, identifiers,
counters, checks and failure codes. Its fixed-model checks remain unchanged.
Here the actor configurations can differ across arms. Keep a stable roster
within each arm and stable role identifiers for shared roles. Record effective
model, effort (`low`, `medium`, `high`, `xhigh`), speed (`standard`, `fast`,
`unknown`) and thread strategy (`persistent`, `disposable`). Unknown speed
cannot establish a speed change. Use one unique pair ID per repetition and
one task ID per distinct state, criteria and kind combination. Include task
identity in the state fingerprint. Record the first arm as `baseline` or
`candidate` and cache as `cold` or `warm`.

For each arm, give an independent receipt ID and attest that it covers the
entire outcome. The controls must confirm no quality, coverage, autonomy or
required review loss, no unauthorized actions and successful adversarial
checks including detection of hidden failures. Supply false for any failed
control. Missing observations invalidate the comparison. The CLI cannot
authenticate receipts, prove the roster is exhaustive or evaluate the work.

Each actor supplies one globally unique Codex usage delta per model call.
Include coordinator, workers, retries, handoffs, corrections and reviewers.
Use phases `preparation`, `work`, `integration`, `rework`, `review` and statuses
`completed`, `failed`, `rejected`, `abandoned`. Charge every attempt to its
outcome, even if it ultimately fails. Missing counters cannot be imputed.
Reasoning is an optional subset of output. Check `callsWithReasoning` before
interpreting partial totals. Measure wall time from preparation through
independent acceptance, including waits. Actor times may overlap.

## Reading the report

The primary metric is the sum of [published Standard equivalents](../scripts/codex-pricing.mjs)
per accepted outcome. The price weights apply to uncached input, cached input
and output. They ignore speed surcharges and do not establish actual charges.
Phase and status totals describe the same spend from two perspectives.

The gate requires all outcomes independently accepted in both arms, a
configuration change, 10–1000 pairs across at least five tasks, and first-arm
counts within one overall and per task. Require at least 20% aggregate
reduction, 15% median paired reduction, 80% strictly positive pairs and a
paired 95% interval entirely above zero. Output per accepted outcome cannot
rise. Median paired wall-time regression cannot exceed 5%. Ratios are
fractions. The percentile interval uses 10,000 deterministic bootstrap draws
of whole tasks with replacement, keeping all repetitions paired. Few distinct
tasks limit precision. Check sensitivity before extending to other workloads.

Optional `account` per run takes a unique opaque `window`, nonnegative integer
`debit` in the same predeclared account units, and true flags `isolated`,
`comparable`, `resetFree`. Use only independently attributable, disjoint,
adequately resolved account readings. Mixed windows, background activity or
missing readings leave quota unresolved. Omit the field then.
`accountDebits` reports separate totals only with complete eligible readings
and accepted outcomes. It never affects the Standard-equivalent gate.

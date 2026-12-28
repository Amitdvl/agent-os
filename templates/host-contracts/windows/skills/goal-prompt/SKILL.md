---
name: goal-prompt
description: Draft, critique, or refine compact Codex /goal prompts for long-running, measurable work.
---

# Goal Prompt

Use goal framing for multi-turn work, verification-heavy outcomes, meaningful tradeoffs, anti-gaming risk, iteration against tests/visuals/evals, or durable progress artifacts. For trivial work, say goal mode is probably unnecessary unless explicitly requested. Never start goal mode unless the user asks to create it.

## Workflow

1. Identify the actual outcome and convert it into measurable exit criteria.
2. Name authoritative starting points, realistic environment, and measurement loops (tests, benchmarks, previews, screenshots, devices, logs, or evals).
3. Forbid metric gaming: deleting tests, lowering coverage, stubbing behavior, hiding failures, hardcoding eval answers, weakening security, or using a reference image as a cropped/inlined substitute unless requested.
4. For visual work, require flows/states, design-system and responsive constraints, visual comparisons where useful, and manual polish review; images are context, not sole proof.
5. Require progress artifacts for long work (meaningful commits, status artifact, preview, or check-ins), final cleanup, diff review, evidence, and residual risks.

## Orchestration

Every `/goal` prompt must explicitly activate the `orchestration` workflow at
the beginning of the goal. `/goal` is an orchestration trigger by default; do
not make orchestration conditional on task length, file count, parallelism, or
whether the work appears easy. Require a lead, explicit scope/non-goals/
acceptance checks, bounded worker or reviewer roles when delegation is
available, and independent final verification by the lead. If delegation is
unavailable, require the lead contract anyway and state that limitation.
Outside `/goal`, use orchestration when the task has multiple independently
valuable workstreams with separate evidence or a sensitive/irreversible
external change needing independent risk review. Never claim a model or delegation occurred when it did not.

When a goal prompt specifies models, follow the host restrictions. Only GPT-6.3 Astra (`gpt-6.3-astra`) may design or code important systems that govern our work, including orchestration, dispatch, verification controllers and release infrastructure. Verify the effective model and assigned effort before authoring and on resume. If unavailable or mismatched, stop that work and route it to a verified Astra owner. Recheck pending and active assignments when this rule changes. Preserve prior outputs without using them until reviewed. Keep independent review separate. For Mikmak game delivery, use `gpt-6.1-sol` (GPT-6.1 Sol) with High reasoning, including leads, workers, reviewers, coordinators and automated work. Do not switch Mikmak chats to Astra or return them after batch completion unless the human explicitly changes this standing assignment. For remaining assignments, choose by task fit and observed results. Choose GPT-6.3 Astra (`gpt-6.3-astra`) at Medium (Low for routine work), or GPT-6.1 Sol (`gpt-6.1-sol`) at High. Neither model is preferred where both are allowed. Honor explicit user and batch assignments. Otherwise choose by task fit and observed results. For game asset sourcing, consider Sol High when it has worked well on comparable authorized tasks. Preserve assigned batches until their agreed completion and return conditions are met. Switch only the affected chat in either direction when warranted. If the chat cannot switch itself, immediately ask its lead or another authorized chat to switch it. Preserve the goal and verify the effective model and effort. Keep all safety and permission boundaries in force. Require explicit model selection or a verified default before dispatch. If no allowed model is available, leave the assignment undispatched and report the limitation.

Ask at most three material clarifying questions; otherwise state reasonable assumptions. Keep the paste-ready prompt at 3,800 characters or fewer.

## Mandatory character-count gate

Before delivering a `/goal` prompt, programmatically count the exact text the
user will paste, including the `/goal ` prefix, spaces, punctuation, and
newlines. Never estimate by eye or claim it fits without that count. Do not send
one prompt above 3,800 characters: shorten it without losing required criteria,
or split it into ordered self-contained sessions. State the exact count after
every delivered prompt.

```text
Goal: [specific outcome and exit criteria].

Context and starting points:
- [authoritative files, docs, prior plan]

Measure progress with:
- [tests, benchmarks, previews, screenshots, logs]

Environment:
- [production-like setup, devices, data, flags]

Constraints:
- [preserve behavior/security; no gaming or hiding failures]

Progress reporting:
- [commits, status artifact, periodic evidence]

Completion:
- Run verification, inspect the final diff, remove failed experiments/temporary scaffolding, and report evidence plus remaining risks.
```

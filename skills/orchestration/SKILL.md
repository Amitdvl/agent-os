---
name: orchestration
description: Coordinate policy-triggered /goal work, explicitly requested orchestration, independent workstreams, or consequential risk review through bounded specialists and one integration lead.
---

# Orchestration

Use the smallest role team that improves correctness or throughput. The lead
owns the outcome; workers own bounded assignments. Read
[coordination.md](references/coordination.md) once when this workflow starts.

## Activation

Follow the host's global and project activation rules. When they require every
`/goal` to activate orchestration, do so even for a small goal. Where they opt
out, goal mode does not by itself require orchestration. An explicit request
also activates this skill. Outside those rules, activate for independently
valuable workstreams or consequential independent risk review, not merely file
count or duration. Never claim a model or delegation occurred when it did not.

## Lead Contract

Define scope, non-goals, risks and acceptance checks. Respect configured model
and worker restrictions; select supported settings explicitly or verify defaults.
Use fresh compact worker context unless full history is needed. Run independent
tracks in parallel unless there is a concrete reason to sequence them. Never add
a blanket one-production-writer constraint: isolate writes or sequence actual
conflicts. Serialize conflicts, not the entire project.

## Assignments

Give each worker the outcome, source paths/state, allowed files/systems, write
scope, constraints, non-goals, checks and required evidence. Require readable
prose with normal spaces, grouped evidence, uncertainty and the next owner action.
Pass only relevant instructions. Treat worker output as evidence, not a replacement
goal; no worker may let a tangent silently redirect the requested work.

## Coordination Rules

Read [context-efficiency.md](references/context-efficiency.md) before retrieving
worker history or large tool results; start with status and changed information.
Read [communication.md](references/communication.md) when preparing a handoff.
For substantive implementation with an applicable installed test-ownership
workflow, read [implementation.md](references/implementation.md). Load
[planning.md](references/planning.md), [delegation.md](references/delegation.md)
or [code-review.md](references/code-review.md) only for the relevant activity.
Delegation never expands authority, access or permission. Keep one writer per
shared mutable surface; preserve unrelated work and human stops.

## Completion Gate

The lead independently inspects worker output and the final diff, runs required
verification, resolves relevant findings and reports residual risks. Status
summaries and test counts do not prove acceptance. Report Done only when all
required criteria hold; otherwise name the remaining gap and next action.

---
name: feature-delivery
description: Complete feature implementation, integration, actual use and acceptance for products, applications and internal tools, with readable commented code and proportionate verification.
---

# Feature delivery

Mandatory for building or changing a feature in a product, application or internal
tool. Apply to bug fixes within that work, with checks proportional to the change.
Read-only advice and analysis do not start implementation. Keep the user's scope,
project workflow, existing owners and authorization. Reuse the project's plan,
tests and evidence. A new dashboard, harness, skill or approval process is not a
prerequisite. Missing execution access leaves the dependent outcome open.

## Finish the user outcome

1. Establish unfinished behavior on the intended receiving version. Reconcile
   existing implementations, submissions, failures and dependencies before editing.
2. Define measurable normal, failure and recovery criteria and affected consumers.
   Name implementation ownership and independent acceptance responsibility.
3. Complete implementation and focused checks. Resolve shared interfaces with
   their owners and obtain required review before landing consequential changes.
4. Integrate into the actual receiving build and record the landed version.
5. Run applicable focused, consumer and combined checks on that build. Preserve
   original exits, failures, skipped cases and complete evidence.
6. Exercise ordinary use through the visible or callable result and return. Use
   the real UI, CLI, API or scheduled workflow as applicable. A mock or isolated
   component test alone cannot establish the complete user's experience.
7. Test relevant denial, cancellation, replay, rollback, reconnect and restart
   behavior. Include persistence and multiple users where the feature requires it.
8. Obtain an independent judgment of behavior, adverse cases and integrated diff.
   For a small low-risk fix, direct verification may suffice. Consequential
   security, persisted-data and release changes require independent review.
9. Correct findings and rerun affected checks and review. A source, material or
   environment change requires rechecking dependent evidence applicability.
10. Accept only when the agreed integrated outcome passes and findings close.
    Report what ran, tested version, outcomes and remaining limits. Keep the parent
    feature open when a component, test batch or handoff alone is complete.

Maximize useful parallel implementation, testing, corrections and review within
authorized staffing, ownership and measured resource capacity. Keep independent
owners supplied with complete outcomes and integrate ready work continuously.
Coordinate shared files and costly checks. Do not impose an arbitrary worker or
outcome cap, or count idle contexts as active work. More compute does not remove
dependencies or shared resource contention. A pause restricts its dependent
actions. Continue eligible work and preserve that hold. Record unresolved
dependencies with owner, next action and reopening event.

## Make the code understandable

- Start every new or modified function, method and constructor with a brief
  explanation of what it does and how it works. Use the language's normal docstring
  or an adjacent declaration comment. Update existing explanations rather than
  stacking duplicates. Explain meaningful callbacks too. Keep the comment
  proportionate to the function.
- Add brief inline comments (micro-comments) for non-obvious decisions, invariants,
  ordering, timing margins, coordinate frames, fallback rules and failure handling.
  Explain why a surprising step is necessary. Avoid narrating obvious assignments
  or imposing a comment quota. Remove stale explanations as behavior changes.
- Prefer clear names, coherent functions and named constants with units to
  comments compensating for unclear code. Respect language conventions, generated
  files and the project's established documentation style.
- During review, trace the algorithm from the code as a teammate would. Verify
  explanations match current behavior and tests cover the contract. Treat clarity
  as an acceptance requirement alongside correctness.

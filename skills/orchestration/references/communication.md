# Readable decisions and evidence handoffs

Read when preparing a handoff. Pass this communication contract with assignments:
use standalone sentences, normal spaces, punctuation and paragraphs; lead with
the outcome or request, group evidence and uncertainty, then name the next action
and owner. Keep each outcome together. Compactness removes repetition, never
necessary context or readable language.

Send changed information when a decision is needed, a blocker affects another
owner, a contract changes, a verified batch is ready or acceptance is resolved.
Use supported notifications and event-driven status retrieval, while honoring
human progress-update requirements and explicit deadlines. Do not send duplicate
acknowledgments, unchanged status or raw activity as proof of progress.

## Candidate and acceptance states

A worker may mark a verified batch **ready for integration**. That means its
bounded checks passed at a known source state; it does not mean the requested
outcome is accepted. Send the receiving owner a direct handoff before calling
dependent work complete, and verify delivery through the supported channel.
If delivery is unavailable, report the undelivered handoff as a blocker.

Include the exact branch/commit or scoped working-tree/artifact identity, changed
behavior, checks with commands and real results, evidence links, unresolved gaps,
dependencies and the next owner action. Preserve action-critical paths, revisions,
limits and authorization verbatim. Link long logs, matrices and identifier lists;
the receiver must still be able to retrieve the decisive evidence. Do not invent
a commit when the batch is uncommitted.

The lead inspects the diff and evidence, integrates the candidate, runs required
combined checks and independently decides **accepted** or returns specific gaps.
Later relevant changes invalidate stale acceptance and require the appropriate
checks again. A status summary, passing test count or delivered message alone
does not establish acceptance.

For example:

> Save/reload recovery is ready for integration at the linked candidate revision.
> The focused recovery and rejection checks passed; their exact commands, exit
> results and diff are in the evidence record. The combined suite has not run.
>
> Lead action: inspect the candidate, integrate it and run required combined
> checks before accepting the journey.

Adapt the shape to the task, not a rigid form. Before sending, check that the
receiver can identify the result, remaining uncertainty and needed action.
For bounded status retrieval, see [context-efficiency.md](context-efficiency.md).

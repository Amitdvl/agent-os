# Readable decisions and evidence handoffs

Apply this to every message to another chat or agent. Pass it on with assignments.
Start with the request or result in a complete sentence that stands on its own.
One sentence can be enough. For longer messages, group related facts in short
paragraphs or bullets. Distinguish what you verified from what remains unclear.
End with the responsible person or role and the next action when one is needed.

Before sending, reread the exact message as plain text. Check the boundaries
around inline code, links and inserted values. Keep spaces between words even
when formatting disappears. Preserve literal identifiers and commands. Shorten
by removing repetition or linking long evidence.

For example, replace `publishedtoorigin/main` with a message like this.

> I published the parser fix to `origin/main`.
>
> - `npm test` passed locally with exit code 0.
> - Windows CI is still running. Deployment is pending.
>
> Release lead, check the Windows result before deploying.

Send changed information when a decision is needed, a blocker affects another
owner, a contract changes, a verified batch is ready or acceptance is resolved.
Use supported notifications and event-driven status retrieval, while honoring
human progress-update requirements and explicit deadlines. Do not send duplicate
acknowledgments, unchanged status or raw activity as proof of progress.

## Choose the receiver before sending

- Own the authorized outcome through checks, fixes, independent review and submission. Resume eligible work without asking for routine permission, source nomination or a new assignment. Check existing grants, holds and actual accepted capacity before dispatch.
- Route findings directly to the responsible owner. Use the shared request and submission queue for routine state and final batches when the receiver reads it. Confirm delivery. Otherwise send one coherent handoff per changed decision. Keep original failures and evidence linked. Never wake a lead for acknowledgments, progress, queue waits or unchanged retries. Leads batch findings back to owners.
- Immediately alert affected owners to urgent failures and stops. Escalate to the lead when action needs its authority, conflicting ownership or design resolution, unresolved consequential risk or exhausted alternatives. Keep explicit human reporting and independent acceptance intact.

An invitation is pending until accepted. Check existing assignments before
seeking a qualified alternative. A refusal is neither a reservation nor a
reason to dispatch several reviewers for one opening. Continue disjoint work.
Where the host denies a direct route, use an accessible shared record with
a confirmed reader. If necessary the supported parent relays one complete
decision packet. Keep undelivered obligations open. Never bypass host limits.

A changed decision includes a new failure, changed scope, a consequential
correction or a needed receiver action. Group related findings with the exact
source, owner, next action, evidence and outstanding gates. Check delivery
before retrying an ambiguous send. Do not wait to bundle urgent hazards.
Use the existing reservation record for shared capacity, with one custodian
publishing retirement. A wait never grants a retry. Recheck admission.

## Candidate and acceptance states

A worker may mark a verified batch **ready for integration**. That means its
bounded checks passed at a known source state; it does not mean the requested
outcome is accepted. Verify the receiving owner can read the handoff through the agreed queue
or a direct message before calling dependent work complete.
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

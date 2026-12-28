# Readable decisions and evidence handoffs

When status could be unclear, distinguish proposals, implemented changes, isolated tests, published instructions and observed live behavior. Name any blocker, the decision still needed and who owns it.

## Arrange the return before requesting review

When selecting an independent review, identify the exact producer, bound
turn, immutable source, allowed correction and next useful work for both
owners. Preserve the complete findings, original failures and missing gates
in the existing shared record. Agree who will read the decision at turnover.
Where the lead already permits conditional standby, pair the review with one
explicit, short-lived, single-use producer grant through the existing control.
Bind the exact return condition in the authorized wording. A grant reserves
no vacancy. Do not issue one where the condition cannot be checked.

On a genuine independent RETURN, verify the actual decision and source against
the grant. An active owner consumes the queued correction in the same turn.
For a completed owner, the designated coordinator must recheck the unchanged
turn, grant, expiry, exact wording, scope, stops, roster and available capacity,
then use the normal locked admission, preparation, guarded send and settlement.
On PASS, continue the next eligible obligation without a correction send.
On mismatch, expiry or missing authority, retain the obligation for the
authorized lead. Never retry an uncertain send. Report urgent hazards at once.
After a handoff, continue another eligible outcome or state the real blocker.

At turnover and before long checks, compare actual remaining useful work
against the rolling target. Include all workers and all missed time. A
reserved slot, active chat or queued request earns no useful-time credit.
A completed turn does not retire a goal. Do not count an owner with possible
automatic restarts as a free slot without verified lifecycle coverage.
Message interception alone cannot guard creation or automatic continuation.

### Check a current owner

For important system design or code, check the author before work and on
resume. Bind the expected IDs and effort from the assignment before reading.
Use `acquireOwnerRoute(readThread, options)` with the native reader returning
its decoded result and options `{route, expectedThreadId, expectedTurnId, effort}`.
It issues a single initial request. Verify the actual tool call and response
together. Never substitute a cached page or follow a cursor for this check.

For a host that passes the result to the CLI, construct exactly
`request = {threadId, includeTurns: true, turnLimit: 1, itemLimit: 1, maxOutputCharsPerItem: 0}`.
Take `startedAtMs = Date.now()` immediately before the native read_thread call
and `receivedAtMs = Date.now()` on return. Verify at acquisition that the
actual request is identical, with no cursor or itemCursor. Send
`{request, startedAtMs, receivedAtMs, response}` on stdin in the same operation,
using the decoded result as response. Keep errors and all lifecycle fields.
Never persist private transcripts. Discard observations over 30 seconds old.
An older page can also say newest_first with limit 1. A nextCursor in the
response is normal. The CLI checks reported inputs only and cannot attest
that the caller used the native reader or paired the right response. If the
original acquisition cannot be checked, hold the action and acquire it again.

    node scripts/worker-status.mjs --route system-author --effort high --thread-id THREAD --turn-id TURN -

Use the assigned effort. For a returned Mikmak game task only, use
`--route game-return --effort high` with the same identity options. Never use
the game route for system authorship. Unknown or contradictory lifecycle
and mismatched settings stay held. If host status cannot be read, report the
gap. A match is evidence about one turn, never permission, a freshness token,
a grant or an automatic send. Recheck before action. This helper does not
monitor the host or authenticate the review.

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

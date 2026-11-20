# Readable agent communication

Use this contract in assignments and handoffs. A coordination message should be
understandable on its own, including when the human reads it in the app.

Use normal sentences, spacing, punctuation and blank lines. Start with the result
or request, group the evidence, and finish with the next action and its owner when
needed. Use a few bullets for parallel facts or a table for a comparison. Keep one
coherent outcome together instead of sending scattered fragments. Do not repeat
unchanged status.

Keep long hashes, identifier lists, matrices and raw logs in linked task evidence.
Include exact values in the message when they are needed to act safely or find the
right artifact. Preserve commands, paths, limits, authorization conditions and
machine-readable data verbatim. Compactness never justifies run-together words,
cryptic status tokens or omission of required context.

For example:

> The save-and-reload checks passed on the candidate revision. The change is ready
> for integration review.
>
> - Evidence: [focused test results](focused-results.md), including the exact
>   revision, commands and exit results.
> - Remaining check: the combined suite has not run.
>
> Lead action: review the linked diff, integrate the candidate and run the combined
> suite before accepting the feature.

Adapt this shape to the task; do not force every message into a rigid template.
Read it once before sending: can the receiver tell what happened, what is still
uncertain and what they need to do without decoding shorthand?

For status retrieval, use changed information and explicit omission counts; see
[context-efficiency.md](context-efficiency.md). A status summary never substitutes
for the exact evidence needed by the next owner.

# Project storage lifecycle

Keep storage decisions in the project's existing creation, verification and
handoff workflow. The read-only `scripts/storage-stewardship.py` helper reports
capacity, same-revision worktree candidates and handoff issues on Windows and
macOS. It writes private evidence but creates no worktree or snapshot and retires
no project data. A successful inspection still
requires owner review of claims, readers, freezes and restoration evidence.

Use Python 3.10 or newer, an absolute ordinary project root, and a private
evidence directory outside every checkout. Use `python` on Windows or `python3`
on macOS, with `-I -B`. The following arguments are placeholders for the actual
project and plan; do not invent a reserve or infer authority from a report.

~~~text
python -I -B scripts/storage-stewardship.py --project PROJECT --evidence-dir EVIDENCE before REVISION EXISTING_PARENT PLANNED_BYTES PROJECT_RESERVE_BYTES
python -I -B scripts/storage-stewardship.py --project PROJECT --evidence-dir EVIDENCE snapshot INPUT_INDEX_SHA256 --receipt-root RECEIPT_AREA
python -I -B scripts/storage-stewardship.py --project PROJECT --evidence-dir EVIDENCE handoff RECEIVING_REVISION ABSOLUTE_CHECKOUT EXPECTED_FULL_HEAD
~~~

Before another checkout, include dependencies and expected outputs in the plan.
Review compatible same-revision copies with their owners. Retain isolation for
concurrent work, independent review and negative or frozen tests. Record reuse
or the reason for another copy in the ordinary task handoff.

Before a fixture snapshot, compare a prepared input-index digest with the bounded
receipt-header hints. The supported receipt format uses `batch-N` directories,
`fixture-snapshot-receipt.json` and `fixture-snapshots.tar`. A matching header is
a lead only. Confirm the complete current input graph, archive bytes, identities,
leases and evidence purpose. Preserve independent occurrences and failed runs.
Do not merge or hardlink evidence merely because payload hashes match.

At handoff, retain the received revision and actual acceptance evidence, all
branches and required Git objects, unique local changes, ignored dependencies,
private profiles and outside evidence. An integrated-looking name, clean status,
old date or ended job does not establish retirement. Reconcile actual consumers;
an artifact-root or planning-prefix value is not itself a recursive physical
input declaration. Unknown declaration semantics remain a hold.

Any later project-managed retirement needs its own exact authorized manifest,
independent review, complete raw-byte and line-ending restoration, native
metadata required by the consumer, and fresh reader/claim/freeze/identity checks.
Use the project's supported nonforced route. The helper does not relax Trashness
source exclusions or grant repository deletion, pruning, resets or cleanup.

Transparent compression is a separate owner-qualified operation. On Windows it
requires an exact native method and disclosure of compression, change-history
and USN effects. Byte equality does not release metadata-sensitive or live
leases. Keep rollback space and verify full reopened hashes. Do not apply this
mechanism by analogy to APFS or alter a frozen object without its exact release.

Report logical and allocated bytes separately, count shared storage once, and
deduct retained recovery material and cleanup artifacts from net savings. Verify
the report's own output growth before its final cost readback. Keep volume free
space as a separate observation when other work is active. A selected runtime
graph provides scope evidence, not the complete shipped-game size or a deletion
list for unmatched historical material.

The helper returns 0 for completed manual review with no detected advisory issue,
3 for a hold and 2 for incomplete or invalid inspection. Preserve native Git
statuses and complete captured output in the private evidence. If safe evidence
persistence fails, report the inspection as incomplete rather than claiming
full retained evidence. These results do
not grant creation or retirement authority. No scheduler or automatic cleanup is
installed. Frozen project adapters, custody, manifests, leases, profiles and raw
evidence remain local; only this portable behavior and its tests are distributed.

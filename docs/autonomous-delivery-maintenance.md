# Autonomous Delivery maintenance and migration

Autonomous Delivery combines a portable operating contract with project-owned
choices and host-private operational state. Adoption does not start a chat, goal,
service or optional runtime. The project retains its full outcome, team and model
choices, acceptance rules, explicit stops, native budgets and qualified tools.
An update is not authority to change those choices or replace a running controller.

## Improvement intake

At completion of work that changes workflow behavior, the owner assesses its
general applicability. This includes incidents that changed no adopted file:
an ignored deferred request, a mistaken domain completion, or a confusing handoff
can expose a reusable contract defect. The completion event initiates the existing
assessment pipeline; there is no background conversation scanner or new daemon.

Use `agent-os templates changes --project "$PROJECT"` for adopted outputs and
declared watches. A watch records only a project-relative path, package source
and baseline hash. Several distinct project files may inform the same package
source. A watch grants no write ownership, imports no contents and never makes
the updater responsible for a project's legacy runtime. Existing watch bindings
remain valid; remapping the same project path to another source is refused.

For a behavioral lesson, write a deliberately extracted, sanitized incident JSON:

```json
{
  "schemaVersion": 1,
  "id": "deferred-request-fulfillment",
  "reason": "An acknowledgment was mistaken for completing an actionable request",
  "applicability": "Workflows that defer requests to a named owner",
  "sourceRefs": [{ "path": "docs/request-policy.md", "hash": "ACTUAL_SHA256" }],
  "owner": "workflow-maintainer",
  "next": "Prepare a portable request fulfillment correction"
}
```

Replace the hash placeholder with the actual lowercase SHA256 of the referenced
project file. References must be safe relative regular files and are rehashed;
their bytes are never copied into an assessment. The owner then uses:

```sh
agent-os templates assess --project "$PROJECT" --by workflow-maintainer --classification general --incident "$INCIDENT_JSON"
agent-os templates propose --project "$PROJECT" --assessment "$ASSESSMENT_ID" --input "$SANITIZED_PROPOSAL_JSON"
```

Classification is an attributable semantic judgment: `general`, `adapter`,
`project` or `uncertain`. The software does not infer generalizability. Incidents
need explicit identity, reason, applicability, owner, source identities and next
action. Identical retries return the same assessment. Changed inputs cannot reuse
an incident identity; use a new identity and retain the old disposition. Project
customizations remain project-only. Uncertain assessments retain the evidence
needed and next owner action. Rejected and superseded proposals remain visible.

Incident JSON permits only those declared fields and bounded text. Do not insert
raw messages, credentials, identities, private machine paths, conversations or
archives. Obvious credential and absolute-path patterns are rejected. That screen
is a heuristic, not a proof of privacy; the author extracts the minimum portable
lesson and an independent reviewer checks its actual content and applicability.
Private evidence stays private. Only explicit sanitized proposal files and release
metadata enter a new package; incident text and project references do not.

The existing proposal, independent regression/compatibility review, immutable
promotion and Agent OS release path remains mandatory. Incident input, reference,
adoption, source, catalog, proposal and evidence drift invalidate dependent review.
Independent role attribution in local metadata is cooperative provenance, not
cryptographic authentication. Neither assessment nor promotion establishes project
acceptance, publication or deployment.

## Declared semantic compatibility

Version 2 declares a `semanticContract` in its catalog descriptor. Its numeric
version and named facets identify the operating contract, and `sources` lists
the package files that carry it. Authority, staffing, lifecycle, goal-control and
acceptance changes are semantic changes even when their implementation is prose.
The author must update the declared contract when any such behavior changes.
The software checks declarations and hashes; it does not claim to understand
arbitrary prose or detect a dishonest unchanged declaration.

An improvement proposal for a declared contract includes `semanticImpact`:

- `compatible` retains the contract and major version. An independent reviewer
  verifies the actual changed behavior, unaffected acceptance and privacy.
- `major` requires a new major version. A changed contract cannot be promoted
  as a same-major update. The migration description identifies the changed scope.

After independent approval, compatible promotion generates a portable
`semanticReview` binding the predecessor version, unchanged contract identity,
before/after contract-source hashes, reviewer role, reason, payload hash and both
evidence hashes. It contains no incident text, private evidence paths or project
identities. Compatible enrollment can consume that exact reviewed predecessor
transition automatically while retaining project configuration and watches.

Declared semantic source identities use canonical UTF8 text with CRLF normalized
to LF (`utf8-lf-v1`). This permits an equivalent Windows or macOS checkout to
consume the same semantic review. A changed prose character still changes that
identity. Raw package, material, execution and evidence hashes remain raw byte
identities and are not replaced by this text-specific compatibility identity.

Missing, malformed, stale or wrong-predecessor semantic review holds an automatic
update. A direct change to declared source bytes cannot qualify merely because
facet names stayed the same. An adopter that skipped the attested predecessor
also holds conservatively; reconcile it using an explicit update preview and the
exact reviewed plan digest. This avoids manufacturing compatibility for an
untested version combination. A trusted local catalog is not a signed security
boundary: fabricated complete provenance requires source/release review, not an
authentication claim by this checker.

A newer major version is reported separately while eligible same-major corrections
can still propagate. Once current within its enrolled major, the project reports
`major-migration-required`; automatic sync does not write the older adoption just
to reflect the new catalog. Review the
complete major migration, chosen components, prerequisites, authority and affected
project policy before applying an explicit `update --plan-digest`. The plan binds
source, configuration, target and semantic identities. Local/upstream conflicts
remain visible rather than overwriting project choices. Published versions remain
immutable. Existing receipt rollback and interrupted-transaction recovery preserve
before/after evidence and refuse unrelated target drift.

## Host-private enrolled project holds

Before a migration could touch a frozen source or executing controller, put its
exact enrolled checkout on hold. The hold is stored in the host-private enrollment
registry, not in project source or its adopted binding. It changes updater
eligibility only; it does not pause a native goal, release a path claim, stop a
process or satisfy any acceptance gate.

```sh
agent-os templates enrollment hold --project "$PROJECT" --by integrator --reason "Frozen controller verification" --next "Controller and owned descendants retire"
agent-os templates enrollment status --project "$PROJECT"
agent-os templates sync-enrolled --apply
agent-os templates enrollment release --project "$PROJECT" --by integrator --reason "Controller retirement verified" --next "Next eligible synchronization"
```

`--state-home` selects an explicit private registry for qualification or an
isolated host setup. Hold and release require a bounded reason, owner role and
next eligible event. They operate only on the exact already-enrolled absolute
project path and read back the mutation. They do not expand enrollment, remap
another checkout or silently expire a hold. All template entries for that exact
project share its eligibility disposition. A release makes the project eligible
for ordinary checks; it does not bypass conflicts, prerequisites, semantic
migration, pinning or interrupted transaction recovery.

The private registry migrates its prior schema while preserving every original
project entry. Before the first mutation from schema 1, it saves a hash-named
private backup of the exact original registry and verifies that backup. The
schema 2 registry retains that reference, dispositions and history.
`sync-enrolled` returns the complete inventory, including held,
offline, invalid, missing and pinned entries with truthful pending reasons.
It never drops an entry to manufacture zero pending projects. Registry mutation
and sync use the same lock, so a hold cannot race a source update. Existing
dispositions and their history survive re-enrollment and project rollback.

Package rollback uses the current CLI and preserves host-private hold history.
A full Agent OS source rollback to a release whose enrollment reader supports
only schema 1 fails closed on schema 2. Do not claim that older enrolled sync
still works, downgrade the private registry or restore its old backup over newer
holds. Keep affected synchronization pending until a schema-aware controller is
restored. The original backup is recovery evidence, not permission to discard
subsequent hold protection.

Inventory connected hosts and saved private Cloud configurations as required by
[releases](releases.md). A host-private project hold is distinct from a host
release hold. Publishing, hosted checks, machine deployment and project adoption
are separate receipts. Keep held and unreachable targets pending with their owner
and next event, then retry when that event actually occurs.

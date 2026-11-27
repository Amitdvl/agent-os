# Explicit host contracts

A source repository can contain more capabilities and profiles than one owner
has selected. An exact host contract declares that intended subset, reviewed
entrypoint/version variants, instruction body/suffix and machine-owned exclusions.
It does not infer selection from whatever happens to be installed.

The Windows owner contract is `manifest/host-contracts/windows-suite.json`.
Its portable instruction sources preserve every-goal orchestration, the selected
Sol/Terra model policy and existing safety/authority rules. Other source profiles
remain available with their own explicit activation policy. A declared source pin
describes reviewed provenance, not proof of an executable's installed version.
Tool variants may name a declared `registrySource` to preserve platform-specific
provenance in the local inventory. It does not change or authorize installation.

## Preview and lifecycle

```sh
node bootstrap/cli.mjs update --hosts codex --host-contract manifest/host-contracts/windows-suite.json --json
```

Review the exact operation list and conflicts before applying. Existing explicit
task authority still controls changes; this option does not authorize installing
binaries, services, granting access or changing credentials. Ownership
reconciliation can adopt only exact reviewed source matches through the existing
guarded lifecycle. Unknown content, changed selected assets and unknown global
preambles/appendices remain conflicts before writes.

The selected repository-relative path and a rendered-source fingerprint are
stored in the machine-local ledger. Later update/status/doctor operations retain
that selection. Source or selector drift requires explicit reviewed selection
again instead of silently deploying a different bulk profile. Private config is
not rewritten. An explicitly declared suffix makes the complete instruction file
owned by this exact contract; any new appendix requires deliberate reconciliation.

Host-owned rule declarations preserve private execution authorization instead of
generating new allow rules. They require an explicit reason and are reported as
outside portable rule comparison. They grant no execution permission. Previously
owned unselected targets retain their old ownership and hashes, with drift shown
as retained diagnostics; a scoped Codex update does not mutate unrelated Claude
guidance or private rules. Selected drift still blocks the selected batch.

## Exact audit

Run `scripts/twin-audit.mjs` with `--selection` and the configured live registry,
tool root, skill root and instruction file arguments. The owner machine keeps
those private paths locally. The audit validates:

- Known, unique selected IDs and explicit reasons for host-only items/variants.
- Repository-contained expected source paths; canonical installed roots and
  discovery-link declarations.
- Exact selected entrypoints, routing, and complete selected package files.
- Exact declared managed body, profile markers and suffix, with no undeclared
  instruction text before or after it.
- Presence of required instruction dependencies and rejection of undeclared
  installed artifacts.

Unselected absent optional packages are not missing owner dependencies. An
installed undeclared package is drift. Missing selected helpers or references
are failures. Host-only exclusions are explicit inventory, never blanket ignores
for mismatches. Legacy all-source auditing remains available without a selection.

Tests challenge missing routes/helpers, modified security and model restrictions,
unknown artifacts, path escapes, source/version drift, lost discovery links,
unknown instruction wrappers, and preservation of private/unselected state.

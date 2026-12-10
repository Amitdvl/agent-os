# Local evidence receipts

For straightforward checks, report the command, tested revision or worktree
state, real exit status and outcome, any skip names and reasons, and where to
read the full output. For costly or release-critical checks, also record the
runtime and the environment and input identities that can affect the result.
Use the project's existing workflow or the local receipt runner below to keep
that evidence. Revalidate the gate and relevant inputs before reusing a result.

Compare what checks prove before consolidating them. Two CI triggers can share
one run when they test equivalent source, inputs and execution conditions and
the remaining run satisfies both release requirements. A proposed-merge check
may exercise different source from a branch-head check. An operating-system
test or a suite with private fixtures still earns its own run when it exercises
required cases unavailable in the other environment.

For a worker checkout, record the accepted feature and integration revisions
with the external receipt. Before retiring that checkout, verify that the
receiver can recover its source and required evidence. The orchestration
[coordination reference](../skills/orchestration/references/coordination.md#checkout-and-evidence-disposition)
owns checkout disposition and acceptance when objectives change.

`bootstrap/context/evidence/index.mjs` is a dependency-free Node 20+ evidence
runner. Its `runEvidence(argv)` export returns an integer exit status and emits
one compact JSON result. It is also directly executable:

```sh
node bootstrap/context/evidence/index.mjs help
node bootstrap/context/evidence/index.mjs capture --store <private-directory> --cwd <project> --scope build --input package.json --input src -- node --test --test-reporter=tap --experimental-test-coverage
```

Select an explicit private store outside **every** Git checkout. Parent paths
are resolved before checking, including not-yet-created directories. If Git
cannot establish that boundary, the operation fails closed. No store, log,
receipt, account state or project evidence belongs in the Agent OS repository.
Select a dedicated directory; filesystem roots, home and the system temp root
are rejected. The runner creates new directories with mode `0700` and files with
mode `0600`, never changing existing directory permissions. Existing POSIX stores
with group/other permission bits fail with guidance to select a private store;
on Windows these modes do not replace the user's existing private directory
ACLs. The owner must select and protect the store. Raw argv, source filenames,
input hashes, diagnostics and complete command output can contain private
information. Do not pass secrets in argv or capture commands that print them.
Environment values are not recorded.

The store is a trusted, caller-owned local artifact directory. SHA-256 receipts
and log hashes detect corruption and ordinary edits; they are **not** signatures,
authenticated approval, tamper resistance against a store owner, or an execution
sandbox. Anyone able to rewrite the store can recompute its checksums. Approval
references are attributed assertions to review against actual user authority;
their presence never grants authority. Keep the directory free of concurrent
untrusted writers. The filesystem check/write steps are not a security boundary
against an attacker changing directory entries between operations.

## Capture and drilldown

`capture --store <dir> [--cwd <dir>] --input <path> ... [--scope <name>]
[--timeout-ms <milliseconds>] -- <executable> <arguments...>` launches one
explicit command with `shell:false`, closed stdin and complete separate stdout
and stderr logs. The caller remains responsible for authorization and the
declared tool's safety contract. This wrapper does not grant arbitrary unattended
action authority. Prefer an absolute executable path when exact selection
matters. Normal PATH lookup is recorded and later checked; Windows executable
lookup supports native `.com`/`.exe` commands. Shell scripts, batch files and
interactive commands require their declared invocation/owning tool, not a hidden
shell fallback.

Before launch, `<id>.start.json` durably records the invocation's cwd, literal
argv, resolved launched executable and streamed content hash, wrapper Node
version/path/platform/architecture, Git HEAD/tree, full worktree dirty status
and digest, and exact relevant input roots and hashes. Untracked file contents
and index entries are hashed separately from working tree edits. Before the
first commit, the receipt identifies the initial branch state and records null
HEAD/tree values. Untracked file contents
throughout the repository contribute to the Git dirty digest even when cwd is
nested. Those source details remain in the private receipt rather than the
compact result. There is no environment dump. Git source discovery can be
unavailable for a non-repository cwd, which is recorded explicitly.

Complete logs are streamed to `<id>.stdout.log` and `<id>.stderr.log`, flushed
to disk and linked by content hashes from `<id>.json`. Each capture persists
the actual child exit code, signal, spawn error, PID and timeout state. A failed
spawn returns `127`; a signaled child returns `128 + signal number`; otherwise
the runner returns the child's exit code. `2` denotes a wrapper/validation or
evidence-write error, accompanied by an error object. A child itself may also
exit `2`; its result includes the ordinary capture receipt. An interrupted
wrapper or evidence-write failure can leave a start record without a finalized
receipt. Such a start record cannot satisfy an acceptance gate.

The optional timeout is a direct-child timeout and stops waiting for inherited
output pipes. It can truncate output still in transit, reports stream errors,
and never claims that descendants were stopped. No timeout is enabled by
default. Scoped external job managers remain authoritative for native process
trees, sessions and teardown. Do not use this wrapper to replace their lifecycle
contracts. A timed-out operation cannot pass even if its direct child exited
zero before a descendant held the pipes open.

The compact primary failure ranks named TAP/other test-failure lines above
generic errors, across both output streams. It retains bounded per-stream
diagnostics, exact log locations and hashes. This is a projection heuristic;
the raw evidence is authoritative. Retrieve bounded details with:

```sh
node bootstrap/context/evidence/index.mjs inspect --store <dir> --id <id>
node bootstrap/context/evidence/index.mjs inspect --store <dir> --id <capture-id> --stream stderr --lines 30
node bootstrap/context/evidence/index.mjs inspect --store <dir> --id <capture-id> --stream primary
node bootstrap/context/evidence/index.mjs inspect --store <dir> --id <capture-id> --stream stdout --from-line 120 --lines 10
```

Stream drilldown allows 1–200 lines, at most 16,000 characters. It reports
truncation explicitly and preserves the full log. Inspection verifies capture
log integrity before displaying details. It may reveal private raw content;
request only the necessary stream/range and retain the evidence link.
The primary failure carries an exact physical stream/line location. Default
stream drilldown starts three lines before that location when it matches the
selected stream; `--stream primary` selects it automatically. `--from-line`
overrides the starting physical line, including for a late failure.

## Acceptance gates

`accept --store <dir> --manifest <file.json>` evaluates an explicit finite
contract. A manifest example, with caller-selected absolute paths and real
receipt IDs substituted, is:

```json
{
  "scope": "build",
  "cwd": "<absolute-project-directory>",
  "dependencies": ["package.json", "src"],
  "gates": [
    {
      "id": "tests",
      "kind": "node-tests",
      "required": true,
      "receipt": "capture-<uuid>",
      "expected": {
        "cwd": "<absolute-project-directory>",
        "argv": ["<absolute-node-executable>", "--test", "--test-reporter=tap", "--experimental-test-coverage"],
        "inputs": ["package.json", "src"]
      },
      "expectedTests": ["ordinary path"],
      "coverage": {"lines": 90, "branches": 80, "functions": 90}
    },
    {
      "id": "publish",
      "status": "skip",
      "approval": {
        "by": "owner",
        "reference": "<actual-request-or-review-reference>",
        "reason": "Local-only scope",
        "gate": "publish",
        "scope": "build"
      }
    }
  ],
  "coverage": {
    "required": ["ordinary-user-path"],
    "covered": [{"id": "ordinary-user-path", "gate": "tests", "test": "ordinary path"}]
  }
}
```

Paths resolve relative to manifest cwd, which defaults to the manifest's
directory. A passing gate requires a finalized successful capture with the
same scope, exact expected cwd, argv and dependency root set, unchanged relevant
inputs, unchanged launched executable/runtime, and intact logs. A capture that
changed its inputs during execution is retained but cannot be reused as a
passing gate. This intentionally requires a fresh verification command after
an input-producing command. Command success alone does not establish a product
contract; choose a fault-sensitive command and complete dependency scope.

Gate IDs and coverage requirement IDs must be unique and nonempty. Gates and
coverage requirements cannot be empty. Required gates default to `true`; an
optional failing gate remains counted and visible. Skip approvals must name
the exact gate and scope, reviewer, reference and reason. A skip never counts
as exercised coverage. Coverage links must name known requirements and gates,
and only actual passing gates satisfy those links. Typed test links must also
name an observed passing `test`; skipped or unobserved names never count.
Gate and coverage
denominators, passed/failed counts, approved skips and first required failure
are reported separately. The full manifest is a dependency of its receipt;
changing the contract invalidates that assessment. Child receipts and their
logs are also dependencies, so later corruption invalidates parent acceptance.

Local acceptance is an evidence evaluation, not independent approval, complete
test discovery or publication. The lead/reviewer still owns contract
completeness, review and the final Done decision.

Every executed gate explicitly selects `kind`: `process`, `node-tests` or
`json-tests`. There is no implicit process-success fallback for a test command.
A `process` gate reports only the actual process result; its requirement links
are visibly caller-attested and never described as measured test coverage.
Process gates cannot specify test-case inventories, per-case skip approvals or
measured coverage thresholds. Use a typed test adapter for those claims.

The Node adapter consumes the actual captured stdout from the installed Node
TAP reporter (`--test-reporter=tap`). It reconciles observed case outcomes with
the `tests`, `suites`, `pass`, `fail`, `cancelled`, `skipped` and `todo` counters.
`expectedTests` must exactly match the complete observed test-case path set;
nested suite paths use `suite > child`. Missing/extra cases, duplicate paths,
inconsistent counters, failed/cancelled/TODO cases and an all-skipped or empty
suite fail even if the process exited zero. An intentionally skipped case needs
one exact entry in `approvedSkips`, containing `test`, `gate`, `scope`, `by`,
`reference` and `reason`. It remains skipped rather than measured coverage.

Optional gate `coverage` thresholds name `lines`, `branches` and/or `functions`
as percentages in 0–100. The adapter requires Node's measured aggregate
`all files` row, such as the one produced by `--experimental-test-coverage`,
and rejects absent values, malformed/out-of-range percentages or duplicate
aggregate rows. Unsupported reporter formats fail closed. Aggregate coverage
does not establish that every intended source file was instrumented; the
project must declare include/exclude policy and dependencies, expected cases
and independent test adequacy review. An empty test body can still pass a test
runner; no receipt mechanism can infer meaningful assertions from that alone.

Default acceptance/inspection shows five failure-first gate/requirement/check
samples and three failure-first cases per gate, with exact totals and omitted
counts. Complete cases, errors and gate records remain in the linked private
JSON receipt. Select a particular result without flooding the transcript:

```sh
node bootstrap/context/evidence/index.mjs inspect --store <dir> --id <acceptance-id> --gate tests
node bootstrap/context/evidence/index.mjs inspect --store <dir> --id <acceptance-id> --gate tests --case "suite > child"
```

### Project-owned JSON test reporters

Non-Node projects can select `kind: "json-tests"` and own a small reporter that
emits exactly one UTF-8 JSON object on captured stdout. Diagnostics belong on
stderr. Its version-1 schema is:

```json
{
  "schemaVersion": 1,
  "kind": "test-results",
  "complete": true,
  "cases": [{"name": "ordinary path", "outcome": "passed"}],
  "counts": {"tests": 1, "pass": 1, "fail": 0, "cancelled": 0, "skipped": 0, "todo": 0},
  "coverage": {"basis": "measured", "lines": 97, "branches": 91, "functions": 100}
}
```

`coverage` is optional unless thresholds are declared. Values must come from
actual project instrumentation; `basis: "measured"` states that contract rather
than authenticating the reporter. Outcomes are `passed`, `failed`, `skipped`,
`cancelled` or `todo`. The adapter verifies the complete flag, version, all six
counts against observed outcomes, unique names, exact `expectedTests`, per-case
skip approvals, nonempty executed passes, and measured coverage validity and
thresholds through the same checks as Node. Reports are bounded to 8 MiB and
10,000 cases. Partial reports, extra stdout, bad UTF-8, missing counters and
unsupported data fail closed. The reporter, its test inputs, configuration and
instrumentation dependencies belong in the capture's exact input roots and
expected command/cwd contract. Independent review must verify the reporter
translates real framework results faithfully; hand-entered JSON is not
independent test evidence.

For example, a project-owned reporter for flat Python `unittest` cases can
collect actual callback outcomes and write the schema above:

```python
import json, sys, unittest

class Reporter(unittest.TestResult):
    def __init__(self):
        super().__init__()
        self.cases = []
    def addSuccess(self, test):
        super().addSuccess(test)
        self.cases.append({"name": test.id(), "outcome": "passed"})
    def addFailure(self, test, error):
        super().addFailure(test, error)
        self.cases.append({"name": test.id(), "outcome": "failed"})
    def addError(self, test, error):
        super().addError(test, error)
        self.cases.append({"name": test.id(), "outcome": "failed"})
    def addSkip(self, test, reason):
        super().addSkip(test, reason)
        self.cases.append({"name": test.id(), "outcome": "skipped"})

result = Reporter()
unittest.defaultTestLoader.loadTestsFromName(sys.argv[1]).run(result)
counts = {"tests": result.testsRun}
for key, outcome in {"pass": "passed", "fail": "failed", "cancelled": "cancelled",
                     "skipped": "skipped", "todo": "todo"}.items():
    counts[key] = sum(case["outcome"] == outcome for case in result.cases)
print(json.dumps({"schemaVersion": 1, "kind": "test-results", "complete": True,
                  "cases": result.cases, "counts": counts}))
sys.exit(0 if result.wasSuccessful() else 1)
```

Capture `python <project-reporter.py> <test-module>` and bind the real Python
executable, exact cwd, reporter/test dependency roots and actual qualified case
names in the manifest. This example intentionally handles flat cases; projects
using subtests, expected failures, parallel execution or coverage instrumentation
must account for those real outcomes in their own reporter and review it. The
typed schema rejects a missing case/count rather than guessing a pass.

## Reuse, historical state and reconciliation

```sh
node bootstrap/context/evidence/index.mjs reuse --store <dir> --id <id>
node bootstrap/context/evidence/index.mjs reconcile --store <dir> --id <id>
```

Receipts are immutable named files. `reuse` returns `0` for `reusable` evidence
and `1` for either `historical` or `needs-reconciliation`. Verified unchanged
dependencies establish reusable state; known changed dependencies or failed
execution are historical. Missing decisive dependency declarations, unreadable
or unsupported/ambiguous dependencies need reconciliation. Ambiguity never
becomes a pass. `reconcile` writes a new linked assessment
instead of overwriting the original. A failure remains historical and cannot
be promoted to a passing gate. Relevant input additions, removals and content
changes invalidate evidence. Unrelated repository changes do not invalidate a
properly scoped receipt merely because HEAD or the full dirty digest changed.
Capture executable resolution/content and wrapper runtime are checked again.
Parents recheck referenced receipts' executable/runtime and material validity,
including through successful preflight/acceptance graphs.
The full starting Git identity remains available for attribution.

The caller must declare all relevant dependencies, including reference assets,
configuration, indirect tool inputs, scripts and version/lock files as needed.
The runner cannot discover dynamic imports, network state, environment-based
behavior, tool plugins, native libraries or external service changes. Include
appropriate explicit version/state artifacts or rerun when these affect the
claim. Reuse is only as complete as that declared scope.

## Scoped searches

`search --store <dir> [--cwd <dir>] --path <file-or-directory> ... --query
<literal> [--scope <name>]` searches every file in the explicit roots. The query
is a single literal UTF-8 line fragment; newline/NUL queries are rejected.
Directory names, file contents, additions, removals and empty directories
contribute to the receipt's scope digest. A negative result says only that the
literal was absent in that exact complete scope at that time. It is never a
claim about the entire project or a semantic search. A different query needs
a different search receipt.

Default limits are 10,000 files, 64 MiB of file content, and 20 projected
matching lines. `--max-files`, `--max-bytes` and `--max-matches` explicitly
adjust those bounds. All scoped files are read before claiming a complete
negative; the match projection alone is clipped and reports omitted matches.
Missing roots, symlinks, non-file/device content, invalid UTF-8, NUL-containing
binary files, permissions/errors and exceeded scope bounds fail closed rather
than producing a false complete negative. Narrow the path set or deliberately
raise a bound. Dependency hashing for other commands shares the default file
and byte bounds; launched executable hashing streams separately without that
input-content size limit.

## Scoped preconditions and failures

`preflight --store <dir> --manifest <file.json>` evaluates declarative checks
without running arbitrary commands. Checks have unique IDs and a single exact
scope:

```json
{
  "scope": "create-report",
  "checks": [
    {"id": "absent-target", "type": "file", "path": "<absolute-private-store>/sandbox/report.txt", "exists": false},
    {"id": "source", "type": "file", "path": "<absolute-source-file>", "exists": true, "sha256": "<expected-content-hash>"}
  ]
}
```

A file check needs an explicit boolean `exists`; `sha256` optionally binds
existing file content. Directories do not satisfy an existing-file check.
A `receipt` check names a current successful receipt of the same scope.
A `failure` check names a failed receipt of the same scope. Unchanged failure
dependencies block that scoped preflight; changed dependencies permit a new
attempt while explicitly requiring a rerun before claiming resolution. A
failure in another scope cannot become a global ban. All relevant paths and
the preflight manifest participate in invalidation.

## Guarded actions

`action --store <dir> --manifest <file.json>` defaults to simulation and
labels its readback `simulated`. The only supported executable action is
exclusive creation of one file inside the selected store's existing `sandbox`
directory, enabled only by the explicit `--execute` flag. This is a local
demonstration of the action contract, not a generalized browser, network,
account, publish or shell-action adapter.

```json
{
  "scope": "create-report",
  "operation": "create-file",
  "target": "<absolute-private-store>/sandbox/report.txt",
  "content": "exact authorized content\n",
  "preflight": "preflight-<uuid>",
  "precondition": {"exists": false},
  "readback": {"sha256": "<SHA-256-of-exact-content>"},
  "approval": {
    "by": "owner",
    "reference": "<actual-authorization-reference>",
    "scope": "create-report",
    "operation": "create-file",
    "target": "<absolute-private-store>/sandbox/report.txt",
    "contentSha256": "<SHA-256-of-exact-content>"
  }
}
```

The target must be an exact normalized absolute path inside that sandbox. A
current successful same-scope preflight must contain an explicit passing
`file` absence check for that exact target; a missing path inherited from
another receipt is insufficient. Approval binds the exact scope, operation,
target and content hash and includes reviewer/reference attribution. Expected
readback must match the content. The runner checks absence again, resolves the
existing parent against sandbox escape, opens exclusively without overwrite,
flushes the file and reads it back by hash. It retains a durable action-start
record before writing and a final receipt with observed readback. Replay
fails when the preflight is stale or the target exists. No recursive deletion,
overwrite, external target, approval bypass or arbitrary unattended command is
provided. Existing task authority remains required for the exact action.

## Verification

Run `node --test tests/context-evidence.test.mjs` for offline executable,
exit/signal/spawn, dirty identity, invalidation, acceptance, search, scoped
preflight and action behavior. Independent adversarial regressions in
`tests/context-adversarial.test.mjs` cover unrelated-capture substitution,
Git-unavailable privacy rejection, noisy failed-test projection, indirect
precondition substitution and invalid UTF-8 negatives. Broader repository
validation, full tests, diff review and the declared owner twin audit remain
the integration lead's responsibility.

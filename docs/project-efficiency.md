# Read-only project startup

Run this helper directly from an Agent OS source checkout on Windows, macOS or
Linux. It accepts an explicit project root or defaults to the current directory.
It neither installs nor changes host configuration.

```sh
node scripts/project-efficiency.mjs --root <project-directory>
node scripts/project-efficiency.mjs --root <project-directory> --node <selected-node-executable>
```

The JSON report combines existing project discovery with the current checkout's
revision, branch, dirty filenames and tracked line-count deltas. From a detached
or disposable worktree it also identifies the checkout holding the locally
declared default branch and reports that checkout's dirty state. Selection uses
the local `origin/HEAD` symbolic reference, then an existing `main` or `master`.
No fetch occurs. `primaryRoot` identifies Git's first worktree independently; it
does not imply that the first worktree holds the default branch. An unknown or
unchecked-out default branch is explicit rather than guessed from a thread name.

Read discovered instructions in full before work. The nearest existing
`.agent-context.json` verification route supplies its original instructions,
commands, material inputs and rules. These commands are displayed, never run.
Relevant package scripts and Gradle manifests help ordinary Studio, robot and
other projects with no route find their existing checks. Gradle candidates need
review against project instructions and CI; simulation is suggested only for
robot projects that actually declare it. The helper never runs builds,
simulation, tests, coverage, deployment, receipt capture or receipt reuse.

## MikMak runtime and portable prerequisites

Select the intended executable explicitly; no machine-specific paths are stored
in this repository. Selection affects this invocation only.

```sh
node scripts/project-efficiency.mjs --root <mikmak-checkout> --node <node-executable> --preflight
```

The helper probes the selected Node executable, checks the package engine range,
puts its directory first on the child PATH, and selects its adjacent npm CLI.
Use `--npm <npm-cli.js>` for a nonstandard Node installation. An inherited
`npm_execpath` is replaced with that selected CLI. The current MikMak engine
requires Node `>=26.12.0 <27`. An incompatible or unsupported range refuses
execution before the project probe starts. Discovery alone reports compatibility
without running project code. Common comparator, exact, wildcard, full caret and
full tilde engine ranges are supported; unsupported syntax stays unknown.

Explicit `--preflight` executes only the recognized MikMak package's declared
portable preflight via `node tools/verification-run.mjs --preflight --profile
portable`, from the package directory. It bypasses npm lifecycle hooks and shell
interpretation. The existing project probe checks the checkout-local Resvg
wrapper/native binding and reports effective Node/npm/platform identities. A
pass proves those prerequisites only. Full private gates still need their
fixture map, material manifest, intended environment/contract and bounded
monitor through the existing verification route. This helper adds no acceptance
receipt or replacement gate.

The project directory and selected executable must already be trusted. The
preflight runs the checkout's own code, under the current user's authority; this
is not an isolation boundary. Runtime probes/preflight have a 30-second process
timeout and a 1 MiB output bound. An output overflow is a failure, not a pass or
silent truncation. Child failures retain stdout/stderr and their numeric exit
status in the error JSON. Usage, discovery and refusal errors exit 2. Successful
discovery/preflight exits 0. Signals, timeout and nonnumeric launch failures exit
1. Normal results/errors are emitted to stdout/stderr respectively. Redirect
them to an explicit private task directory when retaining local evidence.

## Disposable thread context and existing verification

```sh
node scripts/project-efficiency.mjs --root <thread-checkout> --limit 12
node scripts/project-efficiency.mjs --root <thread-checkout> --offset 12 --limit 12 --at <snapshot>
node scripts/project-efficiency.mjs --root <thread-checkout> --base <exact-commit>
```

Each dirty/delta projection includes total count, page offset and continuation.
The default is 12 rows, with a maximum of 50. Current and main checkout pages use
the same offset. Repeat with the returned top-level snapshot while paging;
changed revision, branch, worktree selection, filenames or line counts require
restarting. `--base` selects the current checkout's exact comparison commit;
otherwise tracked deltas compare with its HEAD. Unborn and non-Git projects stay
discoverable. Local Git reads disable optional locks, filesystem monitors,
external diff/text conversion and rename detection.

These summary snapshots are not content fingerprints. They cannot detect
same-line-count edits, ignored content, untracked file-content changes or changes
inside submodules. They are not atomic filesystem snapshots. No private content,
environment values, Git remote URLs or complete worktree inventory is printed;
local paths, filenames, declared commands and runtime identities remain private
task data and must not be committed to the portable repository.

Use the displayed existing verification/reuse commands for the actual source,
runtime, environment, material and log checks. A cheap fresh `git diff --check`
still runs when required. The report never marks old results accepted, omits
skips from project acceptance, or establishes feature/browser/robot readiness.

Run the bounded helper tests with:

```sh
node --test tests/project-efficiency.test.mjs
```

They cover dirty main/disposable worktrees, stable paging and stale refusal,
generic package and Gradle discovery, nested routes, non-Git roots and runtime
refusal before project execution. Real project preflight is an explicit local
integration check, separate from the portable fixture suite.

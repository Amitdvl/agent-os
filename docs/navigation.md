# Find and change Agent OS behavior

Find the owning file, choose the applicable instructions and verify the result. Start with the [capability map](capabilities.md) or run the guide from a checkout.

```sh
node bootstrap/cli.mjs guide
node bootstrap/cli.mjs guide WhatsApp archive
node bootstrap/cli.mjs guide --kind tool wacrawl --limit 1
node bootstrap/cli.mjs guide --read freshness
node bootstrap/cli.mjs render-tool wacrawl
node bootstrap/cli.mjs render-tool wacrawl --routing
```

After releasing this version, the installed launcher supports the same commands as `agent-os guide`. Use the checkout command when investigating a different revision. The guide reads portable definitions. Check the actual machine with `agent-os status --catalog --json` and the relevant tool's declared preflight. A matching name grants no authority.

## Choose the owner

| What needs changing | Edit first | Follow through |
| --- | --- | --- |
| Shared rule | [Policy sources](../policies) | Check [topic selectors](../manifest/policies.json) and host-specific variants. |
| Timing of a rule | [Policy topics](../manifest/policies.json) | Check the brief and every affected topic. |
| Selected Windows instructions | [Owner selection](../manifest/host-contracts/windows-suite.json) | Follow the selected body and suffix paths and the [host runbook](host-contracts.md). |
| Local CLI | [Tools](../manifest/tools.json) and [source pins](../manifest/sources.json) | Check its [routing](../templates/local-tools), rendered contract in [the CLI](../bootstrap/cli.mjs), pack, registry, allow rules and vault requirements. Use the tool-routing contract. |
| Skill or command | The package linked from the map | Check [skills](../manifest/skills.json), [commands](../manifest/commands.json), pack membership and [HUD verification](awareness-command-verification.md). |
| Grouping or defaults | [Packs](../manifest/packs.json) and [profiles](../manifest/profiles.json) | Preview both existing and new installations, including platform exclusions. |
| Project workflow | [Project routes](../.agent-context.json) | Keep inputs, commands and verification rules together. Inspect with `agent-os context project --route guide`. |
| Private preferences and bindings | Host-owned wrapper or private config | Preserve private state. Never copy private values into this repo. |

Tool skills are generated. Use `render-tool` to inspect the portable contract before installation. At execution time, resolve the actual installed skill and its sibling routing file through the selected registry.

One capability may have multiple roles. A search combines aliases for the same source. Use `--kind command` or `--kind workflow` to inspect those projections explicitly. Use `--json` for provenance, owning paths, checks and pagination. With no query, JSON lists each role separately. Follow `next` with `--offset` until it is null. Searches use terms from the source and descriptions, so inspect the routing contract before acting on a match.

## Choose the instruction view

**Strict Portable** remains the default on macOS. It loads all selected policies together. **Guided Portable** selects the same policies, puts the opening rules in the host instruction file and writes ten topic files next to it in `agent-os-topics/`. The explicit Windows owner contract continues to select its own instructions. A managed host contract takes precedence over profile defaults.

```sh
node bootstrap/cli.mjs guide --brief
node bootstrap/cli.mjs guide --topics
node bootstrap/cli.mjs guide --topic implementation
node bootstrap/cli.mjs guide --topic coordination
node bootstrap/cli.mjs setup --profile guided-portable --safe --json
```

The last command previews a core-only setup. Use the [release process](releases.md) for an existing managed installation. Inspect the exact host and pack selection and all operations. To return to full instructions, preview the previous profile through that lifecycle. Unselected owned files may be retained. They are inactive once the instructions no longer reference them. Preserve drift and private wrappers for review.

The guided brief keeps external actions, secrets, archive freshness and Focus Protection in full. Load each applicable topic **before** its decision, including test ownership before substantive implementation and coordination before dispatch. If several apply, read them all. Use the matching checkout for fallback. Never substitute a different release's rules. If the applicable rules are unavailable, pause the affected operation.

## Keep one source per rule

Each topic references a policy and unique opening text of whole paragraphs or bullets. A star selects a whole policy. New paragraphs remain in the opening brief unless explicitly routed. A changed opening may require updating its selector. Validation rejects missing or ambiguous prefixes, overlapping assignments and deferral of the four protected policies. The suite compares all non-heading rule text against the original policies. The twin audit checks exact topic files before including them in the existing obligation checks.

1. Change the source and any affected selectors. Keep examples and regression tests current.
2. Run `npm run guide:build` to refresh the map. `npm run validate` catches stale output.
3. Run `node scripts/guide-trials.mjs` for the matched instruction checks. Use `--evidence` to save a private JSON receipt for `node scripts/context-evaluation.mjs --input FILE`.
4. Run `npm test`, `git diff --check` and the configured owner twin audit. Check the active release separately if the source is ahead. Follow [release and recovery](releases.md) for publishing, approval, readback and rollback.

The trials compare seven fixed routes three times. Their gates require at least 50% fewer startup UTF-8 bytes and 20% fewer aggregate instruction bytes including follow-up reads, with the same required passages present. They exclude private wrappers, request text, model decisions and provider usage. A passing trial does not prove that an agent selects a route correctly. Keep the view opt-in pending independent [matched behavior checks](context-evaluation.md) on affected hosts.

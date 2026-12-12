import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  catalogLimit, observedClipping,
  compactDescription,
  parseFrontmatter,
  parseLiveSkillsPrompt,
  plainLogSkillReads,
  referencedSkillPaths,
  skillEntryIssues,
  usageEvidence,
} from "./skill-cleaner.ts";

test("check JSON is compact and never serializes normalized skill bodies", (context) => {
  const home = mkdtempSync(join(tmpdir(), "skill-cleaner-check-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const fixture = join(home, ".codex", "skills", "check-fixture");
  mkdirSync(fixture, { recursive: true });
  writeFileSync(join(fixture, "SKILL.md"), "---\nname: check-fixture\ndescription: Fixture description never emitted by check JSON.\n---\nUNSERIALIZED_SKILL_BODY_MARKER\n");
  const result = spawnSync(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./skill-cleaner.ts", import.meta.url)), "--no-live", "--no-logs", "--check", "--json"], { encoding: "utf8", cwd: home, env: { ...process.env, HOME: home, USERPROFILE: home } });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.check, true);
  assert.equal(report.ok, false);
  assert.ok(report.counts.discovered > 0, "A body-bearing skill must be present for this serialization check");
  assert.equal("skills" in report, false);
  assert.doesNotMatch(result.stdout, /bodyKey|descKey|description/);
  assert.doesNotMatch(result.stdout, /UNSERIALIZED_SKILL_BODY_MARKER/);
});

test("parses folded and chomped YAML descriptions", (context) => {
  const root = mkdtempSync(join(tmpdir(), "skill-cleaner-frontmatter-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const skill = join(root, "SKILL.md");
  writeFileSync(skill, "---\nname: folded\ndescription: >-\n  First line\n  second line\n---\nBody\n");
  assert.equal(parseFrontmatter(skill)?.description, "First line second line");
});

test("reports dangling and entrypoint-less skill symlinks", (context) => {
  const root = mkdtempSync(join(tmpdir(), "skill-cleaner-integrity-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const valid = join(root, "valid-target");
  const empty = join(root, "empty-target");
  mkdirSync(valid);
  mkdirSync(empty);
  writeFileSync(join(valid, "SKILL.md"), "---\nname: valid\ndescription: fixture\n---\n");
  symlinkSync(valid, join(root, "valid-link"));
  symlinkSync(empty, join(root, "empty-link"));
  symlinkSync(join(root, "vanished-target"), join(root, "broken-link"));
  assert.deepEqual(skillEntryIssues([root]).map((issue) => [issue.status, basename(issue.path)]), [
    ["broken-target", "broken-link"],
    ["missing-entrypoint", "empty-link"],
  ]);
});

test("parses Codex skill roots and model-visible lines", () => {
  const raw = JSON.stringify([
    {
      role: "developer",
      content: [{
        type: "input_text",
        text: `<skills_instructions>
## Skills
### Skill roots
- \`r0\` = \`/tmp/skills\`
### Available skills
- demo: Demo work. (file: r0/demo/SKILL.md)
### How to use skills
</skills_instructions>`,
      }],
    },
  ]);

  const parsed = parseLiveSkillsPrompt(raw);
  assert.equal(parsed.roots.get("r0"), "/tmp/skills");
  assert.deepEqual(parsed.skillLines, [
    "- demo: Demo work. (file: r0/demo/SKILL.md)",
  ]);
});

test("compacts prose into a readable trigger phrase", () => {
  const compact = compactDescription(
    "Use this skill when the user wants to inspect calendars, compare availability, review conflicts, and schedule a meeting with timezone-aware details.",
    90,
  );
  assert.equal(
    compact,
    "inspect calendars, compare availability, review conflicts, and schedule a meeting with...",
  );
  assert.ok(compact.length <= 90);
  assert.doesNotMatch(compact, /audit, clean, verify/);
});

test("extracts user evidence without counting developer prompt listings", () => {
  assert.deepEqual(
    usageEvidence({ session_id: "abc", text: "use $skill-cleaner", ts: 123 }),
    { userText: "use $skill-cleaner" },
  );
  assert.deepEqual(
    usageEvidence({
      type: "response_item",
      payload: {
        type: "function_call",
        arguments: "{\"cmd\":\"cat /tmp/skills/demo/SKILL.md\"}",
      },
    }),
    { callArgs: "{\"cmd\":\"cat /tmp/skills/demo/SKILL.md\"}" },
  );
  assert.deepEqual(
    usageEvidence({
      type: "response_item",
      payload: { type: "message", role: "developer", content: ["$skill-cleaner"] },
    }),
    {},
  );
});

test("resolves relative skill reads from function-call workdirs", () => {
  assert.deepEqual(
    referencedSkillPaths(JSON.stringify({
      cmd: "cat skills/demo/SKILL.md",
      workdir: "/tmp/repo",
    })),
    [resolve("/tmp/repo", "skills/demo/SKILL.md")],
  );
});

test("counts command-like plain-log reads but ignores rendered listings", () => {
  assert.deepEqual(
    plainLogSkillReads([
      "cat skills/demo/SKILL.md",
      "- other: description (file: /tmp/skills/other/SKILL.md)",
    ].join("\n")),
    ["demo"],
  );
});

test("namespaced disable selectors isolate a plugin from canonical and other plugin skills", (context) => {
  const home = mkdtempSync(join(tmpdir(), "skill-cleaner-named-selector-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const canonical = join(home, ".codex/skills/react-best-practices/SKILL.md");
  const duplicate = join(home, ".codex/plugins/cache/openai-curated-remote/build-web-apps/1.0.0/skills/react-best-practices/SKILL.md");
  const other = join(home, ".codex/plugins/cache/openai-curated-remote/specialist/1.0.0/skills/react-best-practices/SKILL.md");
  const sibling = join(home, ".codex/plugins/cache/openai-curated-remote/build-web-apps/1.0.0/skills/shadcn/SKILL.md");
  for (const [file, name] of [[canonical, "react-best-practices"], [duplicate, "react-best-practices"], [other, "react-best-practices"], [sibling, "shadcn"]]) {
    mkdirSync(resolve(file, ".."), { recursive: true });
    writeFileSync(file, `---\nname: ${name}\ndescription: isolated fixture\n---\nFixture ${file}\n`);
  }
  const run = (config: string) => {
    writeFileSync(join(home, ".codex/config.toml"), config);
    const result = spawnSync(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./skill-cleaner.ts", import.meta.url)), "--no-live", "--no-logs", "--json"], {
      cwd: home, encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
  for (const config of [
    '[[skills.config]]\nname = "build-web-apps:react-best-practices"\nenabled = false\n',
    '[[skills.config]]\nenabled = false\nname = "build-web-apps:react-best-practices"\n',
    '[[skills.config]]\nname = "build-web-apps:react-best-practices"\nenabled = false\n[[skills.config]]\nname = "react-best-practices"\nenabled = true\n',
  ]) {
    const report = run(config);
    const fixture = (file: string) => report.skills.find((skill: { path: string }) => skill.path === file);
    assert.equal(fixture(duplicate)?.enabled, false, "The exact namespaced target must be disabled");
    for (const file of [canonical, other, sibling]) {
      assert.equal(fixture(file)?.enabled, true, `Disabling a plugin skill changed ${file}`);
      assert.ok(report.selectedSkills.some((skill: { path: string }) => skill.path === file));
    }
    assert.ok(!report.selectedSkills.some((skill: { path: string }) => skill.path === duplicate));
  }
  const restored = run('[[skills.config]]\nname = "build-web-apps:react-best-practices"\nenabled = true\n');
  assert.equal(restored.skills.find((skill: { path: string }) => skill.path === duplicate)?.enabled, true);
});

test("catalog budget uses the configured cap and distinguishes actual clipping", () => {
  assert.equal(catalogLimit("[skills]\nmax_context_tokens = 9_000 # local"), 9000);
  assert.equal(catalogLimit("skills.max_context_tokens=12000"), 10000);
  assert.equal(catalogLimit("[[skills.config]]\nmax_context_tokens=1"), null);
  assert.equal(catalogLimit("[skills]\nmax_context_tokens=0"), null);
  assert.ok(observedClipping("Read the tool contract", "Read the…"));
  assert.ok(observedClipping("Read the tool contract", ""));
  assert.ok(!observedClipping("Read the tool contract", "Different"));
  assert.ok(!observedClipping("Same", "Same"));
});

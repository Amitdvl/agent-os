import { readFile } from "node:fs/promises";

const [releasePath, scope, ...extra] = process.argv.slice(2);
const validPart = part => /^[A-Za-z0-9_. -]+$/.test(part) && part !== "." && part !== "..";
if (!releasePath || extra.length || !releasePath.split("/").every(validPart)
    || (scope !== undefined && scope !== "--context-only")) {
  console.error("Usage: node scripts/render-codex-context-overlay.mjs HOME_RELATIVE_RELEASE_PATH [--context-only]");
  process.exit(2);
}

const core = await readFile(new URL("../policies/core.md", import.meta.url), "utf8");
const coreLines = core.split(/\r?\n/);
const rulePrefixes = [
  "- When reporting verification,",
  "- During project implementation, assess whether",
  "- Before promoting a global default",
];
if (scope !== "--context-only") rulePrefixes.push("- Before high-memory builds,");
const selectedRules = rulePrefixes.map(prefix => {
  const matches = coreLines.filter(line => line.startsWith(prefix));
  if (matches.length !== 1) throw new Error(`Expected one core rule beginning with ${prefix}`);
  return matches[0];
});

const releaseRoot = '$HOME/' + releasePath;
const lines = [
  "<!-- agent-os-context:start -->",
  "# Project context",
  "",
  '- Use `"' + releaseRoot + '/bin/agent-os" context` for project discovery, focused reads, worker changes, and verification receipts. Prefer a narrower native query when available. Read full instructions and required evidence. Keep complete logs and real exit status. Check gate acceptance and current inputs before reusing results.',
  '- Read `"' + releaseRoot + '/skills/agent-os/references/context.md"` when choosing a context view or verifying evidence.',
  ...selectedRules,
  "<!-- agent-os-context:end -->",
  "",
];
process.stdout.write(lines.join("\n"));

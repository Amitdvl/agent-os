import { readFile } from "node:fs/promises";

const [releasePath, ...extra] = process.argv.slice(2);
const validPart = part => /^[A-Za-z0-9_. -]+$/.test(part) && part !== "." && part !== "..";
if (!releasePath || extra.length || !releasePath.split("/").every(validPart)) {
  console.error("Usage: node scripts/render-codex-context-overlay.mjs HOME_RELATIVE_RELEASE_PATH");
  process.exit(2);
}

const core = await readFile(new URL("../policies/core.md", import.meta.url), "utf8");
const verificationRules = core.split(/\r?\n/).filter(line =>
  line.startsWith("- During project implementation, assess whether"));
const memoryRules = core.split(/\r?\n/).filter(line => line.startsWith("- When memory blocks work,"));
if (memoryRules.length !== 1) throw new Error("Expected one core memory recovery rule");
if (verificationRules.length !== 1) {
  throw new Error("Expected one core verification workflow rule");
}

const releaseRoot = '$HOME/' + releasePath;
const lines = [
  "<!-- agent-os-context:start -->",
  "# Project context",
  "",
  '- Use `"' + releaseRoot + '/bin/agent-os" context` for project discovery, focused reads, worker changes, and verification receipts. Prefer a narrower native query when available. Read full instructions and required evidence. Keep complete logs and real exit status. Check gate acceptance and current inputs before reusing results.',
  '- Read `"' + releaseRoot + '/skills/agent-os/references/context.md"` when choosing a context view or verifying evidence.',
  verificationRules[0],
  memoryRules[0],
  "<!-- agent-os-context:end -->",
  "",
];
process.stdout.write(lines.join("\n"));

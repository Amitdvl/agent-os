import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validateDiscovery } from "../bootstrap/guide-search.mjs";
import { guide } from "../bootstrap/guide.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

// Independent task prompts. Keep expected owners separate from catalog aliases.
const topics = [
  ["implementation", "Who should write regression tests?", "How do I push a new repository to GitHub?"],
  ["maintenance", "Register a new slash command in the HUD", "How do I mirror a reusable skill?"],
  ["coordination", "Run workers in parallel", "How many Codex chats can I open?"],
  ["projects", "Move this chat into a Codex project", "Verify project membership"],
  ["supervision", "Start a supervised goal", "Can goal-supervisor install shared packages?"],
  ["automation", "Schedule recurring work", "Set a heartbeat for this thread"],
  ["resources", "Clean up build artifacts", "We are running out of memory"],
  ["evidence", "Measure token savings", "Compare quota usage across matched runs"],
  ["ui", "My screenshots are blank", "Browser access is blocked"],
  ["research", "Compare tools before choosing one", "Verify product capabilities against official documentation"],
];

const tools = [
  ["wacrawl", "WhatsApp history", "Find old WhatsApp messages", "Search the WhatsApp Desktop archive"],
  ["wacli", "Send a WhatsApp message", "Read live WhatsApp messages"],
  ["birdclaw", "X history", "Search my old tweets"],
  ["peekaboo", "Take a screenshot", "Capture a still image of my screen"],
  ["opencap", "Record my screen", "Start a screen recording"],
  ["remindctl", "today's reminders", "Show me today’s Apple Reminders"],
  ["discrawl", "Discord messages", "Search Discord DMs"],
  ["notcrawl", "Export a Notion archive", "Search archived Notion pages"],
  ["notion", "Append to a Notion page", "Read a page with the Notion API"],
];

async function first(query, ...filters) {
  const json = await guide(root, undefined, [...filters, ...query.split(" "), "--json", "--limit", "1"]);
  const { results } = JSON.parse(json);
  return results.map(row => [row.kind, row.id]);
}

for (const [kind, groups] of [["topic", topics], ["tool", tools]]) {
  for (const [id, ...queries] of groups) {
    const filters = kind === "topic" ? ["--kind", "topic"] : [];
    for (const query of queries) {
      test(`guide finds ${kind} ${id} for “${query}”`, async () => {
        assert.deepEqual(await first(query, ...filters), [[kind, id]]);
      });
    }
  }
}

test("guide gives explicit invocations priority over task and tool matches", async () => {
  for (const invocation of ["$birdclaw", "$wacrawl", "$opencap", "$notion", "/archive", "$trunk-finish"]) {
    assert.deepEqual(await first(invocation), [["command", invocation.slice(1)]], invocation);
  }
});

test("guide does not infer a tool from a fragment of an unrelated word", async () => {
  for (const query of ["xylophone history", "screenshotterzz", "discordant melodies"]) {
    assert.deepEqual(await first(query, "--kind", "tool"), [], query);
  }
});

test("discovery rejects missing, stale or ambiguous routing metadata", () => {
  const rows = [{ kind: "tool", id: "wacrawl" }, { kind: "topic", id: "resources" }];
  const tool = { ...rows[0], terms: ["WhatsApp history"] };
  const topic = { ...rows[1], terms: ["build artifacts"] };
  const valid = {
    version: 1, stopWords: ["the"], aliases: { archive: ["history"] },
    kindTerms: { topic: ["instructions"] }, entries: [tool, topic],
  };
  validateDiscovery(valid, rows);
  for (const entries of [[tool], [topic], [tool, topic, tool], [tool, { ...topic, id: "gone" }],
    [tool, { ...topic, terms: [] }], [{ ...tool, prefers: ["messages"] }, topic]]) {
    assert.throws(() => validateDiscovery({ ...valid, entries }, rows), /discovery (target|vocabulary)/i);
  }
  for (const form of ["history", "archive", "the"]) {
    const aliases = { ...valid.aliases, record: [form] };
    assert.throws(() => validateDiscovery({ ...valid, aliases }, rows), /ambiguous discovery alias/i);
  }
  assert.throws(() => validateDiscovery({ ...valid, kindTerms: { typo: ["tools"] } }, rows), /discovery kind/i);
});

test("unfiltered requests distinguish maintenance, delivery, scheduling and live tools", async () => {
  for (const [query, kind, id] of [
    ["What jobs keep AgentOS up to date?", "guide", "navigation"],
    ["How do I check for drift?", "automation", "agent-os-drift-guard"],
    ["Who is allowed to promote this version?", "guide", "releases"],
    ["Can this run on a timer?", "topic", "automation"],
    ["Can we divide this among several agents?", "topic", "coordination"],
    ["Create a private repository", "topic", "implementation"],
    ["How do I check that my changes made it to GitHub?", "topic", "implementation"],
    ["I need to see what was said on WhatsApp last month", "tool", "wacrawl"],
    ["Send a message via WhatsApp", "tool", "wacli"],
    ["What did I miss in Discord yesterday?", "tool", "discrawl"],
    ["Look up my reminders for this morning", "tool", "remindctl"],
    ["Does Chrome support this feature?", "topic", "research"],
  ]) assert.deepEqual(await first(query), [[kind, id]], query);
  assert.deepEqual(await first("???"), []);
});

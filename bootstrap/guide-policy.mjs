import { readFile } from "node:fs/promises";
import { sourcePath } from "../scripts/twin-audit.mjs";

const protectedIds = ["external-actions", "secrets", "freshness", "focus"];

export async function readPolicy(root, bundle, id) {
  const entry = bundle.policies.policies.find(policy => policy.id === id);
  if (!entry || entry.path !== `policies/${id}.md` || !/^[a-z][a-z0-9-]*$/.test(id)) {
    throw new Error("Unknown guide policy. List policies with guide --kind policy.");
  }
  const path = await sourcePath(entry.path, "guide policy", root);
  return (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
}

// Every new paragraph stays visible unless deliberately assigned to a topic.
// Keep delimiters with the previous block, so contiguous text survives verbatim.
function paragraphs(text) {
  return text.trim().split(/(?<=\n\n)(?=\S)|(?<=\n)(?=- )/).map(body => ({ body }));
}

export async function policyViews(root, bundle) {
  const profile = bundle.profiles.profiles.find(profile => profile.id === "strict-portable");
  if (!profile || protectedIds.some(id => !profile.policies.includes(id))) {
    throw new Error("Incomplete strict-portable safeguards");
  }
  const guided = bundle.profiles.profiles.find(profile => profile.id === "guided-portable");
  if (guided && JSON.stringify(guided.policies) !== JSON.stringify(profile.policies)) {
    throw new Error("Guided Portable must select exactly the Strict Portable policies");
  }
  const policies = new Map();
  for (const id of profile.policies) {
    const text = await readPolicy(root, bundle, id);
    if (!text.trim()) throw new Error(`Empty policy: ${id}`);
    policies.set(id, paragraphs(text));
  }
  const topics = new Map();
  for (const { id, when, selectors } of bundle.policies.topics) {
    if (!/^[a-z][a-z0-9-]*$/.test(id) || topics.has(id) || !when?.trim()) {
      throw new Error(`Invalid or duplicate guide topic: ${id}`);
    }
    const sections = [];
    for (const [policy, prefixes] of Object.entries(selectors)) {
      const blocks = policies.get(policy);
      if (!blocks || protectedIds.includes(policy)) throw new Error(`Cannot defer policy: ${policy}`);
      for (const prefix of prefixes) {
        const selected = prefix === "*" ? blocks : blocks.filter(block => block.body.startsWith(prefix));
        if (!prefix || !selected.length || (prefix !== "*" && selected.length !== 1)) {
          throw new Error(`Expected one match in ${policy} for guide topic ${id}: ${prefix}`);
        }
        for (const block of selected) {
          if (block.owner) throw new Error(`Overlapping guide topics: ${id}, ${block.owner}`);
          block.owner = id;
        }
      }
      const body = blocks.filter(block => block.owner === id).map(block => block.body).join("").trim();
      if (!body) throw new Error(`Empty guide selection: ${policy} in ${id}`);
      sections.push(body);
    }
    if (!sections.length) throw new Error(`Empty guide topic: ${id}`);
    topics.set(id, { when, text: sections.join("\n\n") });
  }
  const always = [...policies.values()].map(blocks =>
    blocks.filter(block => !block.owner).map(block => block.body).join("").trim()).filter(Boolean);
  const brief = [
    "# Strict Portable · task guide",
    "Use this view alongside host and project instructions. Before acting, read each applicable topic in `agent-os-topics/ID.md` beside this instruction file or use the matching release’s `agent-os guide --topic ID`. Recheck triggers as scope changes. If unavailable, read the full selected policies before proceeding. If those are unavailable, stop the affected action. Find capabilities with `agent-os guide WORDS`. Discovery grants no authority.",
    [...topics].map(([id, topic]) => `- **${id}** — ${topic.when}`).join("\n"),
    ...always,
  ].join("\n\n");
  return { brief, topics };
}

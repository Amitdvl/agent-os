import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const template = await readFile(new URL("../templates/automations/archive-inactive-threads/automation.toml", import.meta.url), "utf8");
const prompt = template.match(/^prompt = """([\s\S]*?)"""/m)?.[1].replace(/\s+/g, " ");

test("portable archive automation starts paused and excludes its own run", () => {
  assert.match(template, /^status = "PAUSED"$/m);
  assert.match(template, /^rrule = "\{\{rrule\}\}"$/m);
  assert.match(prompt, /Identify this run and always exclude it/);
  assert.match(prompt, /Never archive ChatGPT conversations, folders or projects/);
  assert.match(prompt, /Never delete anything/);
});

test("archive discovery exhausts each host independently of Recents and local SQLite", () => {
  assert.match(prompt, /Include local and durable .*?absent from Recents/);
  assert.match(prompt, /Include configured host IDs .*?absent from Recents/);
  assert.match(prompt, /each reachable host[^.]*list_threads mode history source codex archived false[^.]*exact hostId and all nextCursor pages before writes/);
  assert.match(prompt, /Deduplicate by host and thread ID/);
  assert.match(prompt, /For local only[^.]*reconcile .*?state_5\.sqlite read-only/);
  assert.match(prompt, /Never require remote rows in the local database/);
  assert.match(prompt, /Never substitute local for a remote host/);
});

test("archive protects live pins and requires migration plus both live checks to release legacy pins", () => {
  assert.match(prompt, /Pinned section itemKeys and pinnedThreads\. Protect the union by exact ID/);
  assert.match(prompt, /isPinned, pinnedIndex zero or higher, and SQLite is_pinned/);
  assert.match(prompt, /pin snapshot is incomplete, unavailable or the current run is unknown, stop without writing/);
  assert.match(prompt, /Preserve legacy pinned-thread-ids unless the local:[^.]*app-server-migrated-pinned-thread-ids-by-host confirms migration of that ID and both complete live pin sources show it unpinned/);
  assert.match(prompt, /Stop on lost pin visibility/);
});

test("archive requires confirmed inactivity strictly beyond seven days and a fresh state check", () => {
  assert.match(prompt, /run start minus 168 hours/);
  assert.match(prompt, /newest reliable activity[^.]*updatedAt[^.]*updated_at_ms and recency_at_ms/);
  assert.match(prompt, /Require strictly older than cutoff[^.]*idle or notLoaded, no active flags, and unpinned/);
  assert.match(prompt, /Skip unknown, missing, active, running, ambiguous or newly changed items/);
  assert.match(prompt, /Refresh pins and live status, archive state and timestamps before writes/);
});

test("archive requires an exact Codex host and thread write followed by history readback", () => {
  assert.match(prompt, /set_thread_archived with source codex, exact hostId, threadId and archived true only/);
  assert.match(prompt, /Never redirect a failed request to another host/);
  assert.match(prompt, /Verify each acknowledgement against the requested ID/);
  assert.match(prompt, /Re-page unarchived history and confirm targeted IDs disappeared and protected threads remain/);
  assert.match(prompt, /Verify local archive flags/);
});

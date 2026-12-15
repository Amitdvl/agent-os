import test from 'node:test';
import assert from 'node:assert/strict';
import { readStart } from './publish.mjs';

function fixture(values, open = false) {
  const calls = [];
  const editor = {
    async waitFor() { assert.ok(open); },
    async evaluate(read) { return read({ children: values.map(textContent => ({ textContent })) }); },
  };
  const dialog = {
    async isVisible() { return open; },
    async waitFor({ state }) { assert.equal(open, state === 'visible'); },
    getByRole(role, { name }) {
      if (role === 'textbox' && name === 'Start skill') return editor;
      assert.equal(name, 'Cancel');
      return { async click() { calls.push(name); open = false; } };
    },
  };
  const page = { getByRole(role, { name }) {
    assert.equal(name, 'Start skill');
    if (role === 'dialog') return dialog;
    return { async click() { calls.push(name); open = true; } };
  } };
  return { page, calls };
}

test('read logical lines with blank lines and one optional final LF', async () => {
  const { page, calls } = fixture(['first', '', 'second', '', 'third', 'fourth', '']);
  assert.equal(await readStart(page), 'first\n\nsecond\n\nthird\nfourth');
  assert.deepEqual(calls, ['Start skill', 'Cancel']);
});

test('do not disturb a user editor or leave our failed read open', async () => {
  const existing = fixture([], true);
  await assert.rejects(readStart(existing.page), /Preserve/);
  assert.deepEqual(existing.calls, []);
  for (const lines of [[], ['a\nb'], [null]]) {
    const own = fixture(lines);
    await assert.rejects(readStart(own.page), /structure/);
    assert.deepEqual(own.calls, ['Start skill', 'Cancel']);
  }
});

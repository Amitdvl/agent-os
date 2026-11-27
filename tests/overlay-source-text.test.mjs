import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { reviewedSource } from '../scripts/skill-overlays.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('reviewed source accepts only exact approved bytes or their CRLF checkout form', () => {
  const approved = Buffer.from('# Reviewed instruction\n\nPreserve authority.\n');
  const digest = hash(approved);
  assert.deepEqual(reviewedSource(approved, digest, 'fixture'), approved);
  assert.deepEqual(reviewedSource(Buffer.from(approved.toString().replaceAll('\n', '\r\n')), digest, 'fixture'), approved);
  for (const changed of [
    Buffer.from('\uFEFF' + approved.toString().replaceAll('\n', '\r\n')),
    Buffer.from(approved.toString().replace('Preserve', 'Remove')),
    Buffer.from(approved.toString().replaceAll('\n', '\r')),
    Buffer.concat([approved, Buffer.from([0xff])]),
  ]) assert.throws(() => reviewedSource(changed, digest, 'fixture'));
});

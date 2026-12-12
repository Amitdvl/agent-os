import test from 'node:test';
import assert from 'node:assert/strict';
import { enrollmentMode } from '../scripts/promotion/enrollment.mjs';

test('verified-main requires an explicit enrollment flag and keeps host audit arguments separate', () => {
  const auditArgs = ['--selection', 'manifest/host-contracts/windows-suite.json'];
  assert.deepEqual(enrollmentMode([...auditArgs]), { mode: undefined, auditArgs });
  assert.deepEqual(enrollmentMode(['--verified-main', ...auditArgs]), { mode: 'verified-main', auditArgs });
  assert.deepEqual(enrollmentMode(['--verified-main']), { mode: 'verified-main', auditArgs: [] });
  assert.throws(() => enrollmentMode(['--verified-main', '--verified-main']), /verified-main/);
  assert.throws(() => enrollmentMode(['--verified-main=false']), /verified-main/);
});

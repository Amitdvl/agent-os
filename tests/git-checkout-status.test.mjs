import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCheckoutStatus } from '../scripts/git-checkout-status.mjs';

const sha='a'.repeat(40);

test('porcelain checkout identity accepts clean and named-branch states without deciding detached mode',()=>{
  assert.deepEqual(parseCheckoutStatus(`# branch.oid ${sha}\n# branch.head (detached)\n`),{revision:sha,branch:'(detached)',clean:true});
  assert.deepEqual(parseCheckoutStatus(`# branch.oid ${sha}\n# branch.head (detached)\n1 .M N... 100644 100644 100644 ${sha} ${sha} file.mjs\n`),{revision:sha,branch:'(detached)',clean:false});
});

test('malformed or duplicate checkout identity headers fail closed',()=>{
  assert.equal(parseCheckoutStatus(`# branch.oid ${sha}\n# branch.head main\n# branch.head (detached)\n`),null);
  assert.equal(parseCheckoutStatus(`# branch.oid ${sha}\n# branch.head main\n# branch.oid ${'b'.repeat(40)}\n`),null);
  assert.equal(parseCheckoutStatus(`# branch.oid ${sha}\n# branch.head (initial)\n`),null);
  assert.deepEqual(parseCheckoutStatus(`# branch.oid ${sha}\n# branch.head main\n? untracked.mjs\n`),{revision:sha,branch:'main',clean:false});
});

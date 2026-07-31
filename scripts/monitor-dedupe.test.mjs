import test from 'node:test';
import assert from 'node:assert/strict';
import { duplicateSelections } from './monitor-dedupe.mjs';

test('duplicate selections use normalized exact TikTok account ids', () => {
  const ids = { seq: 'seq', account: 'account' };
  const allRecords = [
    row('r1', 1, '@Alpha'),
    row('r2', 2, 'https://www.tiktok.com/@beta'),
    row('r3', 3, ' alpha\n'),
    row('r4', 4, 'BETA'),
    row('r5', 5, 'gamma'),
  ];

  const duplicates = duplicateSelections(allRecords.slice(2), allRecords, ids);

  assert.deepEqual(duplicates.map((item) => ({
    recordId: item.record.recordId,
    accountId: item.accountId,
    originalSeq: item.originalSeq,
  })), [
    { recordId: 'r3', accountId: 'alpha', originalSeq: 1 },
    { recordId: 'r4', accountId: 'beta', originalSeq: 2 },
  ]);
});

function row(recordId, seq, account) {
  return { recordId, values: { seq, account } };
}

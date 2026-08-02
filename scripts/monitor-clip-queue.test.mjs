import test from 'node:test';
import assert from 'node:assert/strict';
const clipQueue = await import('./monitor-clip-queue.mjs').catch(() => ({}));

test('clip queue maps formula-selected source rows into four target fields', () => {
  assert.equal(typeof clipQueue.clipQueueRecordsFromSource, 'function');
  const ids = {
    account: 'account',
    nickname: 'nickname',
    profileUrl: 'profileUrl',
    priority: 'priority',
    needsEditing: 'needsEditing',
  };
  const records = [
    row('r1', 'alpha', 'Alpha', 'https://www.tiktok.com/@alpha', '100k，一级优先', '是'),
    row('r2', 'beta', 'Beta', 'https://www.tiktok.com/@beta', '30k，二级优先', '否'),
  ];

  assert.deepEqual(clipQueue.clipQueueRecordsFromSource(records, ids), [{
    accountId: 'alpha',
    nickname: 'Alpha',
    profileUrl: 'https://www.tiktok.com/@alpha',
    priority: '100k，一级优先',
  }]);
});

test('clip queue rejects editing rows without a formula priority', () => {
  const ids = {
    account: 'account', nickname: 'nickname', profileUrl: 'profileUrl', priority: 'priority', needsEditing: 'needsEditing',
  };
  const records = [row('r5', 'epsilon', 'Epsilon', 'https://www.tiktok.com/@epsilon', '', '是')];

  assert.throws(() => clipQueue.clipQueueRecordsFromSource(records, ids), /no clip priority/);
});

function row(recordId, account, nickname, profileUrl, priority, needsEditing) {
  return {
    recordId,
    values: { account, nickname, profileUrl, priority, needsEditing },
  };
}

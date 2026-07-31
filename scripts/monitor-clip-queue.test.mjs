import test from 'node:test';
import assert from 'node:assert/strict';
const clipQueue = await import('./monitor-clip-queue.mjs').catch(() => ({}));

test('clip queue only includes today successful rows marked for editing', () => {
  assert.equal(typeof clipQueue.clipQueueRecordsFromSource, 'function');
  const ids = {
    account: 'account',
    profileUrl: 'profileUrl',
    priority: 'priority',
    viral10k: 'viral10k',
    viral30k: 'viral30k',
    viral100k: 'viral100k',
    date: 'date',
    runStatus: 'runStatus',
    needsEditing: 'needsEditing',
  };
  const records = [
    row('r1', 'alpha', 'https://www.tiktok.com/@alpha', '100k，一级', 1, 1, 1, '2026-07-31 00:00:00', '成功', '是'),
    row('r2', 'beta', 'https://www.tiktok.com/@beta', '30k，二级', 1, 1, 0, '2026-07-31 00:00:00', '待重试', '是'),
    row('r3', 'gamma', 'https://www.tiktok.com/@gamma', '10k，三级', 1, 0, 0, '2026-07-30 00:00:00', '成功', '是'),
    row('r4', 'delta', 'https://www.tiktok.com/@delta', '', 0, 0, 0, '2026-07-31 00:00:00', '成功', '否'),
  ];

  assert.deepEqual(clipQueue.clipQueueRecordsFromSource(records, ids, '2026-07-31 00:00:00'), [{
    accountId: 'alpha',
    profileUrl: 'https://www.tiktok.com/@alpha',
    priority: '100k，一级优先',
  }]);
});

test('clip queue rejects editing rows without a qualifying viral count', () => {
  const ids = {
    account: 'account', profileUrl: 'profileUrl', viral10k: 'viral10k', viral30k: 'viral30k', viral100k: 'viral100k',
    date: 'date', runStatus: 'runStatus', needsEditing: 'needsEditing',
  };
  const records = [row('r5', 'epsilon', 'https://www.tiktok.com/@epsilon', '', 0, 0, 0, '2026-07-31 00:00:00', '成功', '是')];

  assert.throws(() => clipQueue.clipQueueRecordsFromSource(records, ids, '2026-07-31 00:00:00'), /no qualifying viral count/);
});

function row(recordId, account, profileUrl, priority, viral10k, viral30k, viral100k, date, runStatus, needsEditing) {
  return {
    recordId,
    values: { account, profileUrl, priority, viral10k, viral30k, viral100k, date, runStatus, needsEditing },
  };
}

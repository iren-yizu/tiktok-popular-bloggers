import assert from 'node:assert/strict';
import test from 'node:test';
import * as monitorDedup from './monitor-dedup.mjs';
import {
  MONITORING_ADVICE_LABELS,
  MONITORING_STATUS_LABELS,
} from './monitor-option-labels.mjs';

const { groupRecordsByAccount } = monitorDedup;

const record = (recordId, account) => ({ recordId, values: { account } });

test('groups rows by normalized account, preserving first-seen order (A5)', () => {
  const { groups, duplicateRows, duplicateGroups } = groupRecordsByAccount([
    record('r1', 'NewsMan'),
    record('r2', '@newsman'),
    record('r3', 'otherguy'),
    record('r4', 'https://www.tiktok.com/@newsman?lang=en'),
  ], (r) => r.values.account);

  assert.equal(groups.length, 2);
  assert.equal(groups[0].accountId, 'newsman');
  assert.deepEqual(groups[0].records.map((r) => r.recordId), ['r1', 'r2', 'r4']);
  assert.equal(groups[1].accountId, 'otherguy');
  assert.equal(duplicateRows, 2);
  assert.deepEqual(duplicateGroups.map((group) => ({
    accountId: group.accountId,
    recordIds: group.records.map((item) => item.recordId),
  })), [{
    accountId: 'newsman',
    recordIds: ['r1', 'r2', 'r4'],
  }]);
});

test('rows with empty accounts are dropped from grouping', () => {
  const { groups, duplicateRows } = groupRecordsByAccount([
    record('r1', ''),
    record('r2', '   '),
    record('r3', 'real'),
  ], (r) => r.values.account);
  assert.equal(groups.length, 1);
  assert.equal(duplicateRows, 0);
});

test('finds a full-table duplicate for a scoped row even when its peer is outside the scope', () => {
  assert.equal(typeof monitorDedup.findGlobalDuplicateBlocks, 'function');
  const selected = record('rec-selected', '@NewsMan');
  selected.values.advice = MONITORING_ADVICE_LABELS.continue;
  const outsideScope = record('rec-outside', 'NEWSman');
  outsideScope.values.advice = MONITORING_ADVICE_LABELS.delete;

  const result = monitorDedup.findGlobalDuplicateBlocks({
    allRecords: [selected, outsideScope],
    scopedRecords: [selected],
    getAccount: (item) => item.values.account,
  });

  assert.deepEqual(result, {
    blockedGroups: [{ accountId: 'newsman', records: [selected] }],
    blockedRecords: [selected],
    duplicateAccountsBlocked: 1,
    duplicateRowsBlocked: 1,
  });
});

test('does not treat blank account cells as a global duplicate', () => {
  assert.equal(typeof monitorDedup.findGlobalDuplicateBlocks, 'function');
  const firstBlank = record('rec-blank-1', '');
  const secondBlank = record('rec-blank-2', '   ');

  assert.deepEqual(monitorDedup.findGlobalDuplicateBlocks({
    allRecords: [firstBlank, secondBlank],
    scopedRecords: [firstBlank, secondBlank],
    getAccount: (item) => item.values.account,
  }), {
    blockedGroups: [],
    blockedRecords: [],
    duplicateAccountsBlocked: 0,
    duplicateRowsBlocked: 0,
  });
});

test('pauses every row for a duplicate account until an operator confirms it', () => {
  assert.equal(typeof monitorDedup.duplicateAccountPauseUpdates, 'function');
  assert.deepEqual(monitorDedup.duplicateAccountPauseUpdates([{
    accountId: 'same',
    records: [{ recordId: 'rec-1' }, { recordId: 'rec-2' }],
  }], {
    monitoringStatus: 'status',
    failReason: 'reason',
  }), [
    {
      recordId: 'rec-1',
      fields: { status: MONITORING_STATUS_LABELS.paused, reason: '重复账号 ID：@same；等待人工确认' },
    },
    {
      recordId: 'rec-2',
      fields: { status: MONITORING_STATUS_LABELS.paused, reason: '重复账号 ID：@same；等待人工确认' },
    },
  ]);
});

test('review mode reports duplicate account groups without automatic monitoring-status writes', () => {
  assert.equal(typeof monitorDedup.duplicateAccountUpdatesForRun, 'function');
  const duplicateGroups = [{
    accountId: 'same',
    records: [{ recordId: 'rec-1' }, { recordId: 'rec-2' }],
  }];

  assert.deepEqual(
    monitorDedup.duplicateAccountUpdatesForRun(duplicateGroups, {
      monitoringStatus: 'status',
      failReason: 'reason',
    }, { review: true }),
    [],
  );
});

test('daily duplicate pauses leave invalid scoped rows available for a correction write', () => {
  const duplicateGroups = [{
    accountId: 'same',
    records: [{ recordId: 'rec-valid' }, { recordId: 'rec-invalid' }],
  }];

  assert.deepEqual(
    monitorDedup.duplicateAccountUpdatesForRun(duplicateGroups, {
      monitoringStatus: 'status',
      failReason: 'reason',
    }, { excludedRecordIds: ['rec-invalid'] }),
    [{
      recordId: 'rec-valid',
      fields: { status: MONITORING_STATUS_LABELS.paused, reason: '重复账号 ID：@same；等待人工确认' },
    }],
  );
  assert.deepEqual(
    monitorDedup.duplicateAccountUpdatesForRun(duplicateGroups, {
      monitoringStatus: 'status',
      failReason: 'reason',
    }, { review: true, excludedRecordIds: ['rec-invalid'] }),
    [],
  );
});
